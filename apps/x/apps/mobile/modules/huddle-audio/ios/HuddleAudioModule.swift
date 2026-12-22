import AVFoundation
import AVKit
import ExpoModulesCore
import WebRTC

// A huddle's audio on the phone (2026-12-12, docs/huddles.md "On the phone").
// react-native-webrtc leaves the audio session to WebRTC, whose default is the
// voice-chat mode on the earpiece. A huddle is a hands-free standup, so it
// starts on the speaker, moves to AirPods or a headset when one is connected,
// and the person can pick another route with the system's own picker. WebRTC
// applies this configuration each time it starts the call's audio, so it is
// set before the call connects.
public class HuddleAudioModule: Module {
  private var observer: NSObjectProtocol?
  // A group huddle's speech loop (HuddleVoice.swift), while a group call is on.
  private var voice: HuddleVoice?
  private var interruption: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("HuddleAudio")

    Events("onRouteChange", "onVoiceMic", "onVoiceClip", "onVoiceInterrupted")

    Function("configure") {
      let config = RTCAudioSessionConfiguration.webRTC()
      config.category = AVAudioSession.Category.playAndRecord.rawValue
      // Voice chat keeps the hardware echo cancelling GPT-Live relies on.
      config.mode = AVAudioSession.Mode.voiceChat.rawValue
      config.categoryOptions = [.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP, .allowAirPlay]
      RTCAudioSessionConfiguration.setWebRTC(config)
    }

    // Whether WebRTC may run the call's audio (2026-12-12, the call made ahead): off, the call
    // connects with WebRTC's audio unit stopped, so a call made while the start screen shows
    // neither opens the mic (or lights its indicator) nor plays anything; Start turns it on. This
    // is WebRTC's manual audio, the switch CallKit apps use; WebRTC starts the unit when it is on.
    Function("setAudioEnabled") { (enabled: Bool) in
      let session = RTCAudioSession.sharedInstance()
      session.useManualAudio = true
      session.isAudioEnabled = enabled
    }

    // A group huddle's mic and voices (2026-12-22, #1798): the mic as 16 kHz PCM in base64 with how
    // loud it is, and each clip's start and end, as events.
    AsyncFunction("startVoice") { [weak self] (promise: Promise) in
      Self.askForMic { granted in
        DispatchQueue.main.async {
          guard let self else { return promise.resolve() }
          guard granted else {
            return promise.reject("ERR_MIC", "Allow the microphone in Settings to huddle from your phone.")
          }
          if self.voice != nil { return promise.resolve() }
          let voice = HuddleVoice(
            onMic: { [weak self] audio, level in self?.sendEvent("onVoiceMic", ["audio": audio, "level": level]) },
            onClip: { [weak self] kind, id in self?.sendEvent("onVoiceClip", ["kind": kind, "id": id]) }
          )
          do {
            try voice.start()
          } catch {
            voice.stop()
            return promise.reject("ERR_VOICE", "Couldn’t start the huddle’s audio: \(error.localizedDescription)")
          }
          self.voice = voice
          // A phone call or Siri takes the audio: the huddle ends, as when another app takes the desktop's mic.
          self.interruption = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
          ) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:))
            if type == .began { self?.sendEvent("onVoiceInterrupted", [:]) }
          }
          promise.resolve()
        }
      }
    }

    Function("stopVoice") { [weak self] in
      self?.voice?.stop()
      self?.voice = nil
      if let interruption = self?.interruption { NotificationCenter.default.removeObserver(interruption) }
      self?.interruption = nil
    }

    Function("setVoiceMuted") { [weak self] (muted: Bool) in
      self?.voice?.muted = muted
    }

    AsyncFunction("playClip") { [weak self] (id: String, base64: String) in
      try self?.voice?.play(id: id, base64: base64)
    }

    Function("clearClips") { [weak self] in
      self?.voice?.clear()
    }

    Function("voiceLevels") { [weak self] () -> [String: Float] in
      return self?.voice?.levels() ?? ["mic": 0, "out": 0]
    }

    OnDestroy { [weak self] in
      self?.voice?.stop()
      self?.voice = nil
    }

    Function("currentRoute") { () -> [String: String] in
      return Self.route()
    }

    OnStartObserving("onRouteChange") { [weak self] in
      self?.observer = NotificationCenter.default.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
      ) { [weak self] _ in
        self?.sendEvent("onRouteChange", Self.route())
      }
    }

    OnStopObserving("onRouteChange") { [weak self] in
      if let observer = self?.observer {
        NotificationCenter.default.removeObserver(observer)
      }
      self?.observer = nil
    }

    View(HuddleRoutePickerView.self) {
      Prop("tint") { (view: HuddleRoutePickerView, tint: UIColor) in
        view.picker.tintColor = tint
        view.picker.activeTintColor = tint
      }
    }
  }

  /** The system's mic permission, asked for the first time if need be. */
  static func askForMic(_ done: @escaping (Bool) -> Void) {
    if #available(iOS 17.0, *) {
      AVAudioApplication.requestRecordPermission(completionHandler: done)
    } else {
      AVAudioSession.sharedInstance().requestRecordPermission(done)
    }
  }

  /** Where the call's sound goes now: its kind, for the button's icon, and its name. */
  static func route() -> [String: String] {
    guard let output = AVAudioSession.sharedInstance().currentRoute.outputs.first else {
      return ["kind": "speaker", "name": "Speaker"]
    }
    let kind: String
    switch output.portType {
    case .builtInSpeaker: kind = "speaker"
    case .builtInReceiver: kind = "phone"
    case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE: kind = "bluetooth"
    case .headphones, .usbAudio: kind = "headphones"
    case .airPlay, .carAudio: kind = "airplay"
    default: kind = "other"
    }
    return ["kind": kind, "name": output.portName]
  }
}

/** The system's audio route picker (speaker, iPhone, AirPods…), the same one FaceTime shows. */
class HuddleRoutePickerView: ExpoView {
  let picker = AVRoutePickerView()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    picker.prioritizesVideoDevices = false
    addSubview(picker)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    picker.frame = bounds
  }
}

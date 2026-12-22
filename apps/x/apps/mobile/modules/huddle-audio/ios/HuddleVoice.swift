import AVFoundation

// A group huddle's own speech loop on the phone (2026-12-22, #1798; docs/huddles.md "A group"). A group
// never runs on GPT-Live, so the phone hears and speaks for itself, as the desktop does: the mic goes
// to speech-to-text as 16 kHz PCM, and each agent's lines come back as clips in its own voice. Both run
// on one engine with the system's voice processing on, so the agents' voices are cancelled out of the
// mic as FaceTime's are, and the person can talk over them.
final class HuddleVoice {
  /** What the speech-to-text takes: 16 kHz, mono, 16-bit. */
  static let micFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
  /** What every clip is played as; each is converted to it. */
  private static let playFormat = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1)!

  private let engine = AVAudioEngine()
  private let player = AVAudioPlayerNode()
  private var micConverter: AVAudioConverter?
  private var running = false
  // Clips in the order they were given; the first is sounding.
  private var queue: [String] = []
  // Bumped by stop(): a clip stopped early doesn't report its end as if it had played out.
  private var generation = 0
  private let lock = NSLock()
  private var micLevel: Float = 0
  private var outLevel: Float = 0
  var muted = false

  private let onMic: (String, Float) -> Void
  private let onClip: (String, String) -> Void

  init(onMic: @escaping (String, Float) -> Void, onClip: @escaping (String, String) -> Void) {
    self.onMic = onMic
    self.onClip = onClip
  }

  func start() throws {
    if running { return }
    let session = AVAudioSession.sharedInstance()
    // As a GPT-Live call's (HuddleAudioModule.configure): hands-free on the speaker, AirPods when on.
    try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP, .allowAirPlay])
    try session.setActive(true)
    // Echo cancelling; a simulator may not have it, and then the call still runs.
    try? engine.inputNode.setVoiceProcessingEnabled(true)

    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: Self.playFormat)
    player.installTap(onBus: 0, bufferSize: 2048, format: Self.playFormat) { [weak self] buffer, _ in
      self?.setLevel(out: Self.rms(buffer))
    }

    let input = engine.inputNode
    let inFormat = input.outputFormat(forBus: 0)
    guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else {
      throw NSError(domain: "HuddleVoice", code: 1, userInfo: [NSLocalizedDescriptionKey: "No microphone"])
    }
    micConverter = AVAudioConverter(from: inFormat, to: Self.micFormat)
    // About a tenth of a second at a time, as the desktop sends.
    input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(inFormat.sampleRate / 10), format: inFormat) { [weak self] buffer, _ in
      self?.heard(buffer)
    }
    engine.prepare()
    try engine.start()
    player.play()
    running = true
  }

  /** Also undoes a start that failed partway. */
  func stop() {
    running = false
    clear()
    engine.inputNode.removeTap(onBus: 0)
    if player.engine != nil {
      player.removeTap(onBus: 0)
      engine.stop()
      engine.detach(player)
    }
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  /** Plays a clip (an MP3, as the voice service sends it) after the ones before it. */
  func play(id: String, base64: String) throws {
    guard running, let data = Data(base64Encoded: base64) else { return }
    let buffer = try Self.decode(data)
    // Scheduled under the lock, so a clear() can't fall between counting the clip and scheduling it.
    lock.lock()
    let gen = generation
    queue.append(id)
    let first = queue.count == 1
    player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      self?.played(id: id, generation: gen)
    }
    if !player.isPlaying { player.play() }
    lock.unlock()
    if first { onClip("start", id) }
  }

  /** Stops what is sounding and drops what is waiting: the person cut in. */
  func clear() {
    lock.lock()
    generation += 1
    queue.removeAll()
    lock.unlock()
    player.stop()
    if running { player.play() }
    setLevel(out: 0)
  }

  func levels() -> [String: Float] {
    lock.lock()
    defer { lock.unlock() }
    return ["mic": muted ? 0 : micLevel, "out": queue.isEmpty ? 0 : outLevel]
  }

  private func played(id: String, generation gen: Int) {
    lock.lock()
    guard gen == generation, queue.first == id else {
      lock.unlock()
      return
    }
    queue.removeFirst()
    let next = queue.first
    lock.unlock()
    onClip("end", id)
    if let next { onClip("start", next) }
  }

  private func setLevel(mic: Float? = nil, out: Float? = nil) {
    lock.lock()
    if let mic { micLevel = mic }
    if let out { outLevel = out }
    lock.unlock()
  }

  private func heard(_ buffer: AVAudioPCMBuffer) {
    guard let converter = micConverter else { return }
    let ratio = Self.micFormat.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 32
    guard let out = AVAudioPCMBuffer(pcmFormat: Self.micFormat, frameCapacity: capacity) else { return }
    var given = false
    var error: NSError?
    converter.convert(to: out, error: &error) { _, status in
      if given {
        status.pointee = .noDataNow
        return nil
      }
      given = true
      status.pointee = .haveData
      return buffer
    }
    if error != nil || out.frameLength == 0 { return }
    let level = Self.rms(buffer)
    setLevel(mic: level)
    guard let samples = out.int16ChannelData else { return }
    // Muted sends silence, not their voice: the speech-to-text drops a stream with nothing on it.
    if muted { memset(samples[0], 0, Int(out.frameLength) * 2) }
    let data = Data(bytes: samples[0], count: Int(out.frameLength) * 2)
    onMic(data.base64EncodedString(), muted ? 0 : level)
  }

  private static func decode(_ data: Data) throws -> AVAudioPCMBuffer {
    // AVAudioFile reads only from a file.
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("huddle-\(UUID().uuidString).mp3")
    try data.write(to: url)
    defer { try? FileManager.default.removeItem(at: url) }
    let file = try AVAudioFile(forReading: url)
    guard let read = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)) else {
      throw NSError(domain: "HuddleVoice", code: 2, userInfo: [NSLocalizedDescriptionKey: "Couldn’t read the clip"])
    }
    try file.read(into: read)
    if read.format == playFormat { return read }
    guard let converter = AVAudioConverter(from: read.format, to: playFormat),
          let out = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(Double(read.frameLength) * playFormat.sampleRate / read.format.sampleRate) + 1024) else {
      throw NSError(domain: "HuddleVoice", code: 3, userInfo: [NSLocalizedDescriptionKey: "Couldn’t convert the clip"])
    }
    var given = false
    var error: NSError?
    converter.convert(to: out, error: &error) { _, status in
      if given {
        status.pointee = .endOfStream
        return nil
      }
      given = true
      status.pointee = .haveData
      return read
    }
    if let error { throw error }
    return out
  }

  /** How loud a buffer is, 0 to 1, as the desktop's orb reads its mic. */
  private static func rms(_ buffer: AVAudioPCMBuffer) -> Float {
    guard let channel = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
    var sum: Float = 0
    for i in 0..<Int(buffer.frameLength) { sum += channel[i] * channel[i] }
    return min(1, (sum / Float(buffer.frameLength)).squareRoot() * 6)
  }
}

Pod::Spec.new do |s|
  s.name           = 'HuddleAudio'
  s.version        = '1.0.0'
  s.summary        = 'The audio route of a huddle call: speaker, Bluetooth or the earpiece.'
  s.author         = 'Rowboat'
  s.homepage       = 'https://github.com/rowboatlabs/rowboat'
  s.license        = 'Apache-2.0'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.swift_version  = '5.9'
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # The WebRTC that react-native-webrtc links, whose audio session this configures.
  s.dependency 'JitsiWebRTC'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift}"
end

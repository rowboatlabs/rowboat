Pod::Spec.new do |s|
  s.name           = 'MemoryURLCache'
  s.version        = '1.0.0'
  s.summary        = 'Keeps the app’s HTTP cache in memory, so no request body is written to disk.'
  s.author         = 'Rowboat'
  s.homepage       = 'https://github.com/rowboatlabs/rowboat'
  s.license        = 'Apache-2.0'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.swift_version  = '5.9'
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift}"
end

Pod::Spec.new do |s|
  s.name           = 'ImsBeacon'
  s.version        = '0.1.0'
  s.summary        = 'Classroom iBeacon detection and native check-in for IMS attendance'
  s.description    = 'Core Location beacon monitoring/ranging that posts attendance check-ins from native code, so it works when iOS relaunches the app in the background.'
  s.author         = 'IMS Learning Engineering'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true
  # Swift 5 language mode: the controller is a main-thread singleton and delegate (no strict-concurrency annotations).
  s.swift_version  = '5.0'
  s.frameworks     = 'CoreLocation', 'CoreBluetooth', 'UserNotifications'

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end

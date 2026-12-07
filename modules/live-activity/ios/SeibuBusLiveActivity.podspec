Pod::Spec.new do |s|
  s.name           = 'SeibuBusLiveActivity'
  s.version        = '1.0.0'
  s.summary        = 'ActivityKit bridge for the Seibu Bus Live app'
  s.description    = 'A local Expo module that manages the bus departure Live Activity.'
  s.license        = { :type => 'MIT' }
  s.author         = 'Seibu Bus Live'
  s.homepage       = 'https://github.com/nbt-tech/seibu-bus-live'
  s.source         = { :git => 'https://github.com/nbt-tech/seibu-bus-live.git', :tag => s.version.to_s }
  s.module_name    = 'SeibuBusLiveActivity'
  s.ios.deployment_target = '16.2'
  s.swift_version  = '5.9'
  s.source_files   = 'LiveActivityModule.swift'
  s.dependency 'ExpoModulesCore'
end

# Ported from pingdotgg/t3code@8f52da1d59d9f786251ff0bb2812e632a41fcfde,
# apps/mobile/modules/t3-native-controls/ios/T3NativeControls.podspec. MIT, Copyright (c) 2026 T3 Tools Inc.
Pod::Spec.new do |s|
  s.name = 'TaskflowBackgroundGrace'
  s.version = '1.0.0'
  s.summary = 'Keeps the Taskflow connection alive briefly after the app leaves the foreground.'
  s.description = 'An app delegate subscriber that begins a background task on willResignActive and ends it on didBecomeActive or on expiry.'
  s.author = 'Taskflow'
  s.homepage = 'https://github.com/kuindji/taskflow'
  s.license = { :type => 'MIT' }
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end

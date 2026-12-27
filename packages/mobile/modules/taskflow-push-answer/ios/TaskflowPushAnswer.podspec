Pod::Spec.new do |s|
  s.name = 'TaskflowPushAnswer'
  s.version = '1.0.0'
  s.summary = 'Answers an agent\'s request from the buttons on its notification.'
  s.description = 'Registers Approve and Deny for push notifications and sends the answer to the paired computer without starting React Native.'
  s.author = 'Taskflow'
  s.homepage = 'https://github.com/kuindji/taskflow'
  s.license = { :type => 'MIT' }
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoNotifications'
  s.source_files = '*.swift'
end

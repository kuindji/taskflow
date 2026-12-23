Pod::Spec.new do |s|
  s.name = 'TaskflowTabBar'
  s.version = '1.0.0'
  s.summary = 'The main tabs of the Taskflow app.'
  s.description = 'A UITabBar for the sidebar column on iPad and the whole width on iPhone (ported from t3code), with BearingKind Pen icons.'
  s.author = 'Taskflow'
  s.homepage = 'https://github.com/kuindji/taskflow'
  s.license = { :type => 'MIT' }
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.resource_bundles = { 'TaskflowTabBarIcons' => ['icons/*.png'] }
  s.source_files = '*.swift'
end

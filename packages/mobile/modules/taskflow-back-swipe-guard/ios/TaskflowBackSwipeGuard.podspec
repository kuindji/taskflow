Pod::Spec.new do |s|
  s.name = 'TaskflowBackSwipeGuard'
  s.version = '1.0.0'
  s.summary = 'Keeps drags inside a view from swiping the page back.'
  s.description = 'A view whose children can be dragged sideways without starting the navigation back gesture.'
  s.author = 'Taskflow'
  s.homepage = 'https://github.com/kuindji/taskflow'
  s.license = { :type => 'MIT' }
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end

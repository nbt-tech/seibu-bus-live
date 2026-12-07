/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: 'widget',
  name: 'SeibuBusLiveActivity',
  displayName: '西武バス',
  bundleIdentifier: '.bus-live-widget',
  deploymentTarget: '16.2',
  frameworks: ['ActivityKit', 'SwiftUI', 'WidgetKit'],
};

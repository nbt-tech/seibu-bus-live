import ActivityKit
import SwiftUI
import WidgetKit

struct BusActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var destination: String
    var routeName: String
    var departureDate: Date
  }

  var stopName: String
}

@available(iOSApplicationExtension 16.2, *)
struct SeibuBusLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: BusActivityAttributes.self) { context in
      HStack(spacing: 14) {
        Image(systemName: "bus.fill")
          .font(.title2)
          .foregroundStyle(Color(red: 0.09, green: 0.39, blue: 0.29))
        VStack(alignment: .leading, spacing: 5) {
          Text(context.attributes.stopName)
            .font(.headline)
            .lineLimit(1)
          Text("\(context.state.destination) ・ \(context.state.routeName)")
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        Spacer(minLength: 4)
        VStack(alignment: .trailing, spacing: 3) {
          Text(context.state.departureDate, style: .time)
            .font(.headline.monospacedDigit())
          Text(context.state.departureDate, style: .timer)
            .font(.caption.monospacedDigit())
            .foregroundStyle(Color(red: 0.09, green: 0.39, blue: 0.29))
        }
      }
      .padding()
      .activityBackgroundTint(Color(red: 0.96, green: 0.97, blue: 0.94))
      .activitySystemActionForegroundColor(Color(red: 0.09, green: 0.39, blue: 0.29))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Image(systemName: "bus.fill")
            .foregroundStyle(Color.green)
        }
        DynamicIslandExpandedRegion(.trailing) {
          Text(context.state.departureDate, style: .timer)
            .font(.caption.monospacedDigit())
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 3) {
            Text(context.attributes.stopName)
              .font(.headline)
              .lineLimit(1)
            Text("\(context.state.destination) ・ \(context.state.routeName)")
              .font(.caption)
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
      } compactLeading: {
        Image(systemName: "bus.fill")
          .foregroundStyle(Color.green)
      } compactTrailing: {
        Text(context.state.departureDate, style: .timer)
          .font(.caption2.monospacedDigit())
      } minimal: {
        Image(systemName: "bus.fill")
          .foregroundStyle(Color.green)
      }
      .keylineTint(Color.green)
    }
  }
}

@available(iOSApplicationExtension 16.2, *)
@main
struct SeibuBusWidgetBundle: WidgetBundle {
  var body: some Widget {
    SeibuBusLiveActivityWidget()
  }
}

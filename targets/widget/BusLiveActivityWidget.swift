import ActivityKit
import Foundation
import SwiftUI
import WidgetKit

struct BusActivityAttributes: ActivityAttributes {
  struct TrackedDeparture: Codable, Hashable {
    var destination: String
    var routeName: String
    var departureDate: Date
  }

  struct ContentState: Codable, Hashable {
    var departures: [TrackedDeparture]
    var trackingStartedAt: Date
  }

  var stopName: String
}

private let activityBackground = Color(red: 0.10, green: 0.15, blue: 0.22)
private let activityPrimaryText = Color.white
private let activitySecondaryText = Color(red: 0.78, green: 0.82, blue: 0.87)
private let activityCountdown = Color(red: 1.00, green: 0.78, blue: 0.24)
private let departureGracePeriod: TimeInterval = 30

private func trackedDeparture(
  in state: BusActivityAttributes.ContentState,
  at date: Date
) -> BusActivityAttributes.TrackedDeparture? {
  if let selected = state.departures.first,
     selected.departureDate <= state.trackingStartedAt,
     date < state.trackingStartedAt.addingTimeInterval(departureGracePeriod) {
    return selected
  }
  return state.departures.first { $0.departureDate > date }
}

private func formatElapsedTime(since departureDate: Date, at date: Date) -> String {
  let seconds = max(0, Int(date.timeIntervalSince(departureDate)))
  let hours = seconds / 3_600
  let minutes = (seconds % 3_600) / 60
  let remainingSeconds = seconds % 60
  if hours > 0 {
    return "\(hours):\(String(format: "%02d", minutes)):\(String(format: "%02d", remainingSeconds))"
  }
  return "\(minutes):\(String(format: "%02d", remainingSeconds))"
}

private struct ActivityTripDetails: View {
  let state: BusActivityAttributes.ContentState

  var body: some View {
    TimelineView(.periodic(from: .now, by: 1)) { timeline in
      if let departure = trackedDeparture(in: state, at: timeline.date) {
        VStack(alignment: .leading, spacing: 3) {
          Text("\(departure.destination) ・ \(departure.routeName)")
            .font(.caption)
            .foregroundStyle(activitySecondaryText)
            .lineLimit(1)
        }
      } else {
        Text("本日の運行終了")
          .font(.caption.weight(.bold))
          .foregroundStyle(activityCountdown)
      }
    }
  }
}

private struct ActivityCountdown: View {
  let state: BusActivityAttributes.ContentState
  var compact = false

  var body: some View {
    TimelineView(.periodic(from: .now, by: 1)) { timeline in
      if let departure = trackedDeparture(in: state, at: timeline.date) {
        let hasDeparted = departure.departureDate <= timeline.date
        VStack(alignment: .trailing, spacing: 2) {
          if hasDeparted {
            Text("−\(formatElapsedTime(since: departure.departureDate, at: timeline.date))")
            .font(
              .system(
                size: compact ? 15 : 28,
                weight: .heavy,
                design: .rounded
              ).monospacedDigit()
            )
            .foregroundStyle(activityCountdown)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
          } else {
            Text(
              timerInterval: timeline.date...departure.departureDate,
              countsDown: true,
              showsHours: true
            )
            .font(
              .system(
                size: compact ? 15 : 28,
                weight: .heavy,
                design: .rounded
              ).monospacedDigit()
            )
            .foregroundStyle(activityCountdown)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
          }
          if !compact {
            Text(departure.departureDate, style: .time)
              .font(.caption.monospacedDigit())
              .foregroundStyle(activitySecondaryText)
          }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(
          hasDeparted
            ? "発車からの経過時間"
            : "発車までの残り時間"
        )
      } else {
        Text(compact ? "終了" : "本日の運行終了")
          .font(.caption.weight(.bold))
          .foregroundStyle(activityCountdown)
      }
    }
  }
}

@available(iOSApplicationExtension 16.2, *)
struct SeibuBusLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: BusActivityAttributes.self) { context in
      HStack(spacing: 14) {
        Image(systemName: "bus.fill")
          .font(.title2)
          .foregroundStyle(activityCountdown)
        VStack(alignment: .leading, spacing: 5) {
          Text(context.attributes.stopName)
            .font(.headline)
            .foregroundStyle(activityPrimaryText)
            .lineLimit(1)
          ActivityTripDetails(state: context.state)
        }
        Spacer(minLength: 4)
        ActivityCountdown(state: context.state)
      }
      .padding()
      .activityBackgroundTint(activityBackground)
      .activitySystemActionForegroundColor(activityPrimaryText)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Image(systemName: "bus.fill")
            .foregroundStyle(activityCountdown)
        }
        DynamicIslandExpandedRegion(.trailing) {
          ActivityCountdown(state: context.state)
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 3) {
            Text(context.attributes.stopName)
              .font(.headline)
              .foregroundStyle(activityPrimaryText)
              .lineLimit(1)
            ActivityTripDetails(state: context.state)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
      } compactLeading: {
        Image(systemName: "bus.fill")
          .foregroundStyle(activityCountdown)
      } compactTrailing: {
        ActivityCountdown(state: context.state, compact: true)
      } minimal: {
        Image(systemName: "bus.fill")
          .foregroundStyle(activityCountdown)
      }
      .keylineTint(activityCountdown)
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

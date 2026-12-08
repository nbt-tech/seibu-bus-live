import ActivityKit
import ExpoModulesCore
import Foundation

private struct LiveActivityDepartureInput: Decodable {
  let destination: String
  let routeName: String
  let departureTimestamp: Double
}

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

public final class LiveActivityModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LiveActivity")

    Function("isAvailable") {
      if #available(iOS 16.2, *) {
        return ActivityAuthorizationInfo().areActivitiesEnabled
      }
      return false
    }

    AsyncFunction("startOrUpdate") {
      (stopName: String, departuresJson: String) async throws -> String in
      guard #available(iOS 16.2, *) else {
        throw NSError(
          domain: "LiveActivity",
          code: 1,
          userInfo: [NSLocalizedDescriptionKey: "ライブアクティビティにはiOS 16.2以降が必要です。"]
        )
      }
      guard ActivityAuthorizationInfo().areActivitiesEnabled else {
        throw NSError(
          domain: "LiveActivity",
          code: 2,
          userInfo: [NSLocalizedDescriptionKey: "設定でライブアクティビティが許可されていません。"]
        )
      }

      guard let data = departuresJson.data(using: .utf8) else {
        throw NSError(
          domain: "LiveActivity",
          code: 3,
          userInfo: [NSLocalizedDescriptionKey: "追跡するバス情報を読み取れませんでした。"]
        )
      }
      let inputs: [LiveActivityDepartureInput]
      do {
        inputs = try JSONDecoder().decode([LiveActivityDepartureInput].self, from: data)
      } catch {
        throw NSError(
          domain: "LiveActivity",
          code: 4,
          userInfo: [NSLocalizedDescriptionKey: "追跡するバス情報の形式が正しくありません。"]
        )
      }
      guard !inputs.isEmpty else {
        throw NSError(
          domain: "LiveActivity",
          code: 5,
          userInfo: [NSLocalizedDescriptionKey: "追跡するバスがありません。"]
        )
      }

      let state = BusActivityAttributes.ContentState(
        departures: inputs.prefix(8).map {
          BusActivityAttributes.TrackedDeparture(
            destination: String($0.destination.prefix(40)),
            routeName: String($0.routeName.prefix(24)),
            departureDate: Date(timeIntervalSince1970: $0.departureTimestamp / 1000)
          )
        },
        trackingStartedAt: Date()
      )
      let lastDeparture = state.departures.last?.departureDate ?? Date()
      let content = ActivityContent(
        state: state,
        staleDate: lastDeparture.addingTimeInterval(60)
      )
      let existingActivities = Activity<BusActivityAttributes>.activities
      if let activity = existingActivities.first(where: { $0.attributes.stopName == stopName }) {
        await activity.update(content)
        for duplicate in existingActivities where duplicate.id != activity.id {
          await duplicate.end(nil, dismissalPolicy: .immediate)
        }
        return activity.id
      }
      for activity in existingActivities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }

      let attributes = BusActivityAttributes(stopName: stopName)
      let activity = try Activity<BusActivityAttributes>.request(
        attributes: attributes,
        content: content,
        pushType: nil
      )
      return activity.id
    }

    AsyncFunction("end") {
      if #available(iOS 16.2, *) {
        for activity in Activity<BusActivityAttributes>.activities {
          await activity.end(nil, dismissalPolicy: .immediate)
        }
      }
    }
  }
}

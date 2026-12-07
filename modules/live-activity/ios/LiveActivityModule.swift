import ActivityKit
import ExpoModulesCore
import Foundation

struct BusActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var destination: String
    var routeName: String
    var departureDate: Date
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
      (stopName: String, destination: String, routeName: String, departureTimestamp: Double) async throws -> String in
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

      let state = BusActivityAttributes.ContentState(
        destination: destination,
        routeName: routeName,
        departureDate: Date(timeIntervalSince1970: departureTimestamp / 1000)
      )
      let content = ActivityContent(state: state, staleDate: state.departureDate.addingTimeInterval(60))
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

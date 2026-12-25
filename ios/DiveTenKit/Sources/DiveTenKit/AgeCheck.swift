/// The age check that Texas (SB 2420) and California (AB 1043) ask of an app from an app store: where
/// Apple says a law applies, ask Apple for the age category at launch. The answer is dropped: the app
/// neither reads, keeps nor sends it, and works the same whatever it is.
@MainActor
public final class AgeCheck {
    private var hasRun = false

    public init() {}

    /// Asks once: a second call on this instance does nothing, so another window or a return to the
    /// welcome page never asks again. `request` runs only when `isEligible` answers true; a failure of
    /// either (no answer from Apple, a sheet that cannot show) is left for the next launch.
    public func run<Answer>(
        isEligible: @MainActor () async throws -> Bool,
        request: @MainActor () async throws -> Answer
    ) async {
        guard !hasRun else { return }
        hasRun = true
        guard (try? await isEligible()) == true else { return }
        _ = try? await request()
    }
}

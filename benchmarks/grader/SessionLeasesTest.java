import java.util.concurrent.atomic.AtomicLong;

/** Clock-controlled tests of real server leases; no inference or GPU required. */
public final class SessionLeasesTest {
    public static void main(String[] args) {
        AtomicLong now = new AtomicLong(0);
        SessionLeases sessions = new SessionLeases(45000, now::get);
        sessions.update("phone", 1, true);
        sessions.update("browser", 1, true);
        check(sessions.count() == 2, "both foreground clients own a lease");
        sessions.update("phone", 2, false);
        check(sessions.count() == 1 && sessions.active("browser"), "closing one client preserves the other");
        sessions.update("phone", 1, true);
        check(!sessions.active("phone"), "delayed heartbeat cannot undo a close");
        sessions.update("phone", 3, true);
        now.set(30000); sessions.update("phone", 4, true);
        now.set(45000);
        check(!sessions.active("browser") && sessions.active("phone"), "crashed client expires; renewed client stays warm");
        now.set(75000);
        check(sessions.count() == 0, "last client expiry allows GPU release");
        sessions.update("phone", 4, true);
        check(sessions.count() == 0, "duplicate old heartbeat cannot revive an expired client");
        sessions.update("phone", 5, true);
        check(sessions.count() == 1, "a genuinely resumed client reopens its lease");
        sessions.update("phone", 6, false);
        check(sessions.count() == 0, "last explicit close permits immediate release");
        System.out.println("Eight session lease checks passed.");
    }
    private static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }
}

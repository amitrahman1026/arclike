using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;

namespace Arclike
{
    public static class Constants
    {
        /// <summary>
        /// The Version in Arclike.csproj, so the setup window and error reports match the build.
        /// The SDK may append "+commit" to the informational version, which is cut off here.
        /// </summary>
        public static readonly string AppVersion =
            (typeof(Constants).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "0.0.0")
            .Split('+')[0];
        public const string AppName = "Arclike";
        public const string AppId = "com.amitrahman1026.arclike";
        public const string NativeMessagingHostName = AppId;
        public const string ManifestFileName = AppId + ".json";
        /// <summary>Fixed by the "key" in extension/manifest.json.</summary>
        public const string ExtensionId = "jlmidbafifiahhcpahkcejphlibhjapo";

        // IPC. Local\ and the session ID keep leader election inside one desktop session, so a
        // copy started from SSH (session 0) cannot take the hook from the logged-on user.
        public const string EventTapMutexName = "Local\\" + AppId + ".hook";
        public static readonly string IpcPipeName = $"{AppId}.ipc.{Process.GetCurrentProcess().SessionId}";
        // One setup window per desktop session. A second launch from the Start menu sets the event,
        // and the first copy shows its window.
        public const string SetupMutexName = "Local\\" + AppId + ".setup";
        public const string ShowSetupEventName = "Local\\" + AppId + ".showSetup";

        // Paths
        public static readonly string AppDataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            AppName);

        public static readonly string BrowserConfigPath = Path.Combine(AppDataDir, "browser_config.json");
        public static readonly string ShortcutsPath = Path.Combine(AppDataDir, "shortcuts.json");
        public static readonly string ManifestDir = Path.Combine(AppDataDir, "manifests");
        public static readonly string DebugLogPath = Path.Combine(AppDataDir, AppName + ".log");

        // UI dimensions
        public const double CardWidth = 220;
        public const double CardHeight = 146;
        public const double CardCornerRadius = 10;
        public const double CardSpacing = 12;
        public const double OverlayPadding = 16;
        public const double OverlayCornerRadius = 20;
        public const double MaxOverlayWidth = 1200;

        // Setup window
        public const double SetupWidth = 460;
        public const double SetupHeight = 580;

        public static void EnsureAppDataDir()
        {
            Directory.CreateDirectory(AppDataDir);
        }
    }
}

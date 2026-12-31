using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

internal static class Launcher
{
    private const string Address = "http://127.0.0.1:32673";

    [STAThread]
    private static void Main()
    {
        bool firstInstance;
        using (var instance = new Mutex(true, "Local\\VisualQaDesktop", out firstInstance))
        {
            if (!firstInstance)
            {
                MessageBox.Show("设计验收已在运行。", "设计验收");
                return;
            }
            try { Run(); }
            catch (Exception error)
            {
                MessageBox.Show(error.Message, "设计验收", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }

    private static void Run()
    {
        var state = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "VisualQA");
        var runtime = Path.Combine(Path.GetTempPath(), "VisualQA-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(runtime);
        Process server = null;
        Process browser = null;
        try
        {
            using (var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            using (var archive = new ZipArchive(payload, ZipArchiveMode.Read))
                archive.ExtractToDirectory(runtime);

            var chrome = FindInstalledBrowser("Google", "Chrome", "chrome.exe");
            var edge = FindInstalledBrowser("Microsoft", "Edge", "msedge.exe");
            var bundled = Path.Combine(runtime, "browser", "chrome.exe");
            var browserPath = chrome ?? edge ?? (File.Exists(bundled) ? bundled : null);
            if (browserPath == null) throw new InvalidOperationException("找不到可用浏览器。");
            var session = Guid.NewGuid().ToString("N");
            var data = Path.Combine(runtime, "jobs");
            var serverInfo = new ProcessStartInfo(Path.Combine(runtime, "node.exe"), "server.js");
            serverInfo.WorkingDirectory = Path.Combine(runtime, "tool");
            serverInfo.UseShellExecute = false;
            serverInfo.CreateNoWindow = true;
            serverInfo.EnvironmentVariables["QA_PORT"] = "32673";
            serverInfo.EnvironmentVariables["QA_PORTABLE_ID"] = session;
            serverInfo.EnvironmentVariables["QA_BROWSER_PATH"] = File.Exists(bundled) ? bundled : browserPath;
            if (chrome != null) serverInfo.EnvironmentVariables["QA_EXTERNAL_CHROME"] = chrome;
            else serverInfo.EnvironmentVariables.Remove("QA_EXTERNAL_CHROME");
            serverInfo.EnvironmentVariables["QA_STATE_DIR"] = Path.Combine(state, "state");
            serverInfo.EnvironmentVariables["QA_DATA_DIR"] = data;
            server = Process.Start(serverInfo);
            WaitForServer(server, session);

            var profile = Path.Combine(state, chrome != null ? "browser-chrome" : edge != null ? "browser-edge" : "browser");
            browser = Process.Start(new ProcessStartInfo(browserPath,
                "--app=" + Address + " --user-data-dir=\"" + profile +
                "\" --no-first-run --no-default-browser-check --disable-background-mode") { UseShellExecute = false });
            browser.WaitForExit();
        }
        finally
        {
            if (browser != null) browser.Dispose();
            if (server != null)
            {
                try
                {
                    if (!server.HasExited) server.Kill();
                    server.WaitForExit();
                }
                finally { server.Dispose(); }
            }
            try { Directory.Delete(runtime, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    private static string FindInstalledBrowser(string vendor, string product, string executable)
    {
        foreach (var root in new[] {
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
        })
        {
            var browser = Path.Combine(root, vendor, product, "Application", executable);
            if (File.Exists(browser)) return browser;
        }
        return null;
    }

    private static void WaitForServer(Process server, string session)
    {
        for (var attempt = 0; attempt < 80 && !server.HasExited; attempt++)
        {
            try
            {
                var request = (HttpWebRequest)WebRequest.Create(Address + "/api/health");
                request.Proxy = null;
                request.Timeout = 400;
                using (var response = request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream()))
                    if (reader.ReadToEnd().Contains("\"portableId\":\"" + session + "\"")) return;
            }
            catch (WebException) { }
            Thread.Sleep(125);
        }
        throw new InvalidOperationException("本地服务启动失败。请检查端口 32673 是否已被占用。");
    }
}

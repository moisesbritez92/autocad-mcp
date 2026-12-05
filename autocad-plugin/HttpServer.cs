using System;
using System.Net;
using System.Text;
using System.Threading.Tasks;
using Autodesk.AutoCAD.ApplicationServices;
using Newtonsoft.Json;
using System.IO;

namespace AutoCAD.MCP.Plugin
{
    public class HttpServer
    {
        private readonly HttpListener _listener;
        private bool _isRunning;
        private readonly CommandProcessor _processor;

        public HttpServer(string prefix)
        {
            _listener = new HttpListener();
            _listener.Prefixes.Add(prefix);
            _processor = new CommandProcessor();
        }

        public void Start()
        {
            if (_isRunning) return;
            _listener.Start();
            _isRunning = true;
            Task.Run(() => HandleIncomingConnections());
        }

        public void Stop()
        {
            _isRunning = false;
            _listener.Stop();
            _listener.Close();
        }

        private async Task HandleIncomingConnections()
        {
            while (_isRunning)
            {
                try
                {
                    var ctx = await _listener.GetContextAsync();
                    ProcessRequest(ctx);
                }
                catch (HttpListenerException)
                {
                    // Listener stopped
                    break;
                }
                catch (Exception ex)
                {
                    Console.WriteLine(ex.Message);
                }
            }
        }

        private async void ProcessRequest(HttpListenerContext ctx)
        {
            var req = ctx.Request;
            var resp = ctx.Response;

            try
            {
                if (req.HttpMethod != "POST")
                {
                    resp.StatusCode = 405;
                    resp.Close();
                    return;
                }

                // Verify Token
                string authHeader = req.Headers["Authorization"] ?? "";
                string expectedToken = Environment.GetEnvironmentVariable("MCP_AUTOCAD_TOKEN", EnvironmentVariableTarget.User) ?? "default-secret-token";
                
                if (!authHeader.StartsWith("Bearer ") || authHeader.Substring(7) != expectedToken)
                {
                     resp.StatusCode = 401;
                     WriteResponse(resp, new { error = "Unauthorized" });
                     return;
                }

                using (var reader = new StreamReader(req.InputStream, req.ContentEncoding))
                {
                    var body = await reader.ReadToEndAsync();
                    var commandRequest = JsonConvert.DeserializeObject<McpCommandRequest>(body);
                    
                    if (commandRequest == null)
                    {
                        resp.StatusCode = 400;
                        WriteResponse(resp, new { error = "Invalid JSON" });
                        return;
                    }

                    // Health check that does not wait for AutoCAD's main thread.
                    if (commandRequest.Command == "__ping__")
                    {
                        WriteResponse(resp, new { status = "ok" });
                        return;
                    }

                    // Execute on Main Thread
                    var result = await ExecuteOnMainThread(commandRequest);

                    WriteResponse(resp, result);
                }
            }
            catch (Exception ex)
            {
                // Argument problems are the caller's fault (400) and carry a message meant for the client.
                bool badRequest = ex is ToolArgumentException || ex is ArgumentException || ex is JsonException;
                resp.StatusCode = badRequest ? 400 : 500;
                string message = ex is Autodesk.AutoCAD.Runtime.Exception acEx
                    ? $"AutoCAD error {acEx.ErrorStatus}: {ex.Message}"
                    : ex.Message;
                try { WriteResponse(resp, new { error = message, type = ex.GetType().Name }); }
                catch { /* client went away */ }
            }
        }

        private void WriteResponse(HttpListenerResponse resp, object data)
        {
            var json = JsonConvert.SerializeObject(data);
            var buffer = Encoding.UTF8.GetBytes(json);
            resp.ContentLength64 = buffer.Length;
            resp.ContentType = "application/json";
            resp.OutputStream.Write(buffer, 0, buffer.Length);
            resp.Close();
        }

        // Helper to run code on AutoCAD main thread
        // Correct pattern: use Application.DocumentManager.ExecuteInCommandContextAsync
        // which queues work on AutoCAD's main execution thread and awaits the result.
        // NOTE: ExecuteInCommandContextAsync only runs when AutoCAD is idle at the command prompt.
        // If a command is waiting for input (e.g. a queued run_command missing inputs), requests
        // wait until it finishes or is cancelled; the MCP client sees a timeout meanwhile.
        private Task<object> ExecuteOnMainThread(McpCommandRequest request)
        {
            var tcs = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);

            // ExecuteInCommandContextAsync marshals the delegate to AutoCAD's main command thread.
            // This is the supported API for calling AutoCAD database operations from a background thread.
            Application.DocumentManager.ExecuteInCommandContextAsync(async (unused) =>
            {
                try
                {
                    var doc = Application.DocumentManager.MdiActiveDocument;
                    if (doc == null)
                    {
                        tcs.SetException(new InvalidOperationException("No active AutoCAD document."));
                        return;
                    }

                    // Commands that must await AutoCAD (Editor.CommandAsync) run without an explicit
                    // document lock: the command context already owns the document.
                    var asyncWork = _processor.TryProcessAsync(request);
                    if (asyncWork != null)
                    {
                        tcs.SetResult(await asyncWork);
                        return;
                    }

                    using (doc.LockDocument())
                    {
                        tcs.SetResult(_processor.Process(request));
                    }
                }
                catch (Exception ex)
                {
                    tcs.TrySetException(ex);
                }
            }, null);

            return tcs.Task;
        }
    }

    public class McpCommandRequest
    {
        public string Command { get; set; } = "";
        public System.Collections.Generic.Dictionary<string, object>? Args { get; set; }
    }
}

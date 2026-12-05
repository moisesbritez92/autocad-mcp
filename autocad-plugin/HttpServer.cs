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
        private readonly System.Threading.SynchronizationContext _mainContext;

        /// <summary>How long a request waits for an active command to finish (MCP_AUTOCAD_BUSY_WAIT_MS, default 20 s).</summary>
        private static readonly int BusyWaitMs =
            int.TryParse(Environment.GetEnvironmentVariable("MCP_AUTOCAD_BUSY_WAIT_MS"), out var ms) && ms > 0 ? ms : 20_000;

        /// <param name="mainContext">SynchronizationContext of AutoCAD's main thread (captured in Initialize).</param>
        public HttpServer(string prefix, System.Threading.SynchronizationContext mainContext)
        {
            _listener = new HttpListener();
            _listener.Prefixes.Add(prefix);
            _processor = new CommandProcessor();
            _mainContext = mainContext;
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

        /// <summary>
        /// Runs a request on AutoCAD's main thread.
        ///
        /// Before, every request called DocumentManager.ExecuteInCommandContextAsync from an HTTP
        /// thread-pool thread and ignored the Task it returns. That API must be called from the main
        /// thread; in practice ~30% of requests were silently dropped (never executed, no response,
        /// client timeout) — e.g. the save_drawing that "got lost" in real use.
        ///
        /// Now the request is posted to the main thread's SynchronizationContext (the UI message
        /// queue, which also wakes AutoCAD when it is in the background) and runs in application
        /// context under LockDocument. While a command is active (CMDACTIVE != 0) it retries every
        /// 200 ms and gives up with a "busy" error after BusyWaitMs, before the client times out.
        /// Only run_command with wait=true needs the command context: ExecuteInCommandContextAsync
        /// is then called from the main thread and its Task is observed.
        /// </summary>
        private Task<object> ExecuteOnMainThread(McpCommandRequest request)
        {
            var tcs = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
            var deadline = DateTime.UtcNow.AddMilliseconds(BusyWaitMs);

            void Attempt(object? _)
            {
                try
                {
                    var doc = Application.DocumentManager.MdiActiveDocument;
                    if (doc == null)
                    {
                        tcs.TrySetException(new InvalidOperationException("No active AutoCAD document."));
                        return;
                    }

                    if (Convert.ToInt32(Application.GetSystemVariable("CMDACTIVE")) != 0)
                    {
                        if (DateTime.UtcNow > deadline)
                        {
                            tcs.TrySetException(new InvalidOperationException(
                                $"AutoCAD is busy: a command has been active for more than {BusyWaitMs / 1000} s " +
                                "(it may be waiting for input). Finish or cancel it (Esc) and retry."));
                            return;
                        }
                        Task.Delay(200).ContinueWith(__ => _mainContext.Post(Attempt, null));
                        return;
                    }

                    if (_processor.NeedsCommandContext(request))
                    {
                        object? partial = null;
                        Exception? failure = null;
                        var execution = Application.DocumentManager.ExecuteInCommandContextAsync(async __ =>
                        {
                            try { partial = await _processor.TryProcessAsync(request)!; }
                            catch (Exception ex) { failure = ex; }
                        }, null);
                        _ = FinishCommandContext(execution, tcs, () => partial, () => failure);
                        return;
                    }

                    using (doc.LockDocument())
                    {
                        tcs.TrySetResult(_processor.Process(request));
                    }
                }
                catch (Exception ex)
                {
                    tcs.TrySetException(ex);
                }
            }

            _mainContext.Post(Attempt, null);
            return tcs.Task;
        }

        /// <summary>
        /// Waits for the command context to end (surfacing a rejected/failed context instead of leaving
        /// the request hanging), then — back in application context — polls CMDACTIVE for up to 3 s to
        /// tell a completed command from one still waiting for input.
        /// </summary>
        private async Task FinishCommandContext(DocumentCollection.ExecutionResult execution, TaskCompletionSource<object> tcs,
                                                Func<object?> partial, Func<Exception?> failure)
        {
            try { await execution; }
            catch (Exception ex) { tcs.TrySetException(ex); return; }

            if (failure() is Exception err) { tcs.TrySetException(err); return; }
            if (partial() is not object tokens)
            {
                tcs.TrySetException(new InvalidOperationException("AutoCAD finished the command context without running the request."));
                return;
            }

            var until = DateTime.UtcNow.AddSeconds(3);
            void Check(object? _)
            {
                try
                {
                    bool idle = Convert.ToInt32(Application.GetSystemVariable("CMDACTIVE")) == 0;
                    if (idle || DateTime.UtcNow > until)
                    {
                        tcs.TrySetResult(_processor.CompleteRunCommand(tokens, finished: idle));
                        return;
                    }
                    Task.Delay(100).ContinueWith(__ => _mainContext.Post(Check, null));
                }
                catch (Exception ex) { tcs.TrySetException(ex); }
            }
            _mainContext.Post(Check, null);
        }
    }

    public class McpCommandRequest
    {
        public string Command { get; set; } = "";
        public System.Collections.Generic.Dictionary<string, object>? Args { get; set; }
    }
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
namespace Microsoft.Rest.ClientRuntime
{
    // Minimal event contracts for compiling the transport without the rest of the generated client.
    public interface IEventListener
    {
        System.Threading.CancellationToken Token { get; }
        System.Threading.Tasks.Task Signal(string id, string message);
    }

    public delegate System.Threading.Tasks.Task<System.Net.Http.HttpResponseMessage> SendAsync(System.Net.Http.HttpRequestMessage request, IEventListener callback);
    public delegate System.Threading.Tasks.Task<System.Net.Http.HttpResponseMessage> SendAsyncStep(System.Net.Http.HttpRequestMessage request, IEventListener callback, ISendAsync next);
}

namespace RuntimeTests
{
    using System;
    using System.Management.Automation;
    using System.Net.Http;
    using System.Threading;
    using System.Threading.Tasks;
    using Microsoft.Rest.ClientRuntime;
    using Microsoft.Rest.ClientRuntime.PowerShell;

    public static class Tasks
    {
        private sealed class Listener : IEventListener
        {
            public CancellationToken Token { get; }
            public Listener(CancellationToken token) => Token = token;
            public Task Signal(string id, string message) => Task.CompletedTask;
        }

        private sealed class Handler : HttpMessageHandler
        {
            private readonly Func<CancellationToken, Task<HttpResponseMessage>> send;
            public Handler(Func<CancellationToken, Task<HttpResponseMessage>> send) => this.send = send;
            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) => send(cancellationToken);
        }

        private static async Task<HttpResponseMessage> SendAsync(HttpMessageHandler handler, CancellationToken token)
        {
            using (var client = new HttpClient(handler) { Timeout = TimeSpan.FromMilliseconds(100) })
            using (var request = new HttpRequestMessage(HttpMethod.Get, "https://localhost.invalid/"))
            {
                return await new HttpClientFactory(client).SendAsync(request, new Listener(token));
            }
        }

        public static Task<HttpResponseMessage> TimeoutAsync()
        {
            return SendAsync(new Handler(async token =>
            {
                await Task.Delay(Timeout.Infinite, token);
                throw new InvalidOperationException("The stalled handler must be canceled.");
            }), CancellationToken.None);
        }

        public static async Task<HttpResponseMessage> CancellationAsync(bool cancelCommand, bool includeTimeout)
        {
            using (var source = new CancellationTokenSource())
            {
                return await SendAsync(new Handler(token =>
                {
                    if (cancelCommand)
                    {
                        source.Cancel();
                    }
                    throw new OperationCanceledException("Canceled by the test handler.",
                        includeTimeout ? new TimeoutException("Intentional cancellation.") : null, source.Token);
                }), source.Token);
            }
        }

        public static Task<HttpResponseMessage> SuccessAsync()
        {
            return SendAsync(new Handler(token => Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)
            {
                Content = new StringContent("{\"value\":[]}")
            })), CancellationToken.None);
        }

        public static AsyncJob BackgroundTimeout()
        {
            var job = new AsyncJob(new TestAsyncCommandRuntimeCommand(), "offline", "offline", CancellationToken.None, () => { });
            using (var finished = new ManualResetEventSlim(false))
            {
                EventHandler<JobStateEventArgs> handler = (sender, args) =>
                {
                    if (args.JobStateInfo.State == JobState.Completed || args.JobStateInfo.State == JobState.Failed)
                    {
                        finished.Set();
                    }
                };
                job.StateChanged += handler;
                try
                {
                    job.Monitor(TimeoutAsync());
                    if (!finished.Wait(TimeSpan.FromSeconds(5)))
                    {
                        job.Dispose();
                        throw new TimeoutException("The background-job test did not finish.");
                    }
                }
                finally
                {
                    job.StateChanged -= handler;
                }
            }
            return job;
        }
    }

    [Cmdlet(VerbsDiagnostic.Test, "AsyncCommandRuntime")]
    public sealed class TestAsyncCommandRuntimeCommand : PSCmdlet
    {
        [Parameter]
        public SwitchParameter Timeout { get; set; }

        [Parameter]
        public Task Task { get; set; }

        [Parameter]
        public SwitchParameter ObserveException { get; set; }

        protected override void ProcessRecord()
        {
            try
            {
                using (var runtime = new AsyncCommandRuntime(this, CancellationToken.None))
                {
                    runtime.Wait(Task ?? ProcessRecordAsync(), CancellationToken.None);
                }
            }
            catch (AggregateException aggregateException)
            {
                if (ObserveException)
                {
                    WriteObject(aggregateException);
                    return;
                }
                foreach (var exception in aggregateException.Flatten().InnerExceptions)
                {
                    WriteError(new ErrorRecord(exception, string.Empty, ErrorCategory.NotSpecified, null));
                }
            }
            catch (Exception exception)
            {
                if (ObserveException)
                {
                    WriteObject(exception);
                }
                else
                {
                    WriteError(new ErrorRecord(exception, string.Empty, ErrorCategory.NotSpecified, null));
                }
            }
        }

        private async Task ProcessRecordAsync()
        {
            if (Timeout)
            {
                using (var response = await Tasks.TimeoutAsync())
                {
                    WriteObject(response.StatusCode);
                }
            }
            else
            {
                await Task.Yield();
                WriteObject("completed");
            }
        }
    }
}

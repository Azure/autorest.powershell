/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
namespace Microsoft.Rest.ClientRuntime
{
    // The pipeline delegate is not exercised by these command-runtime tests.
    public delegate System.Threading.Tasks.Task<System.Net.Http.HttpResponseMessage> SendAsyncStep(object request, object callback, object next);
}

namespace RuntimeTests
{
    using System;
    using System.Management.Automation;
    using System.Net.Http;
    using System.Threading;
    using System.Threading.Tasks;
    using Microsoft.Rest.ClientRuntime.PowerShell;

    public static class Tasks
    {
        private sealed class StalledHandler : HttpMessageHandler
        {
            protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            {
                await Task.Delay(Timeout.Infinite, cancellationToken).ConfigureAwait(false);
                throw new InvalidOperationException("The stalled handler must be canceled.");
            }
        }

        public static async Task TimeoutAsync()
        {
            using (var client = new HttpClient(new StalledHandler()) { Timeout = TimeSpan.FromMilliseconds(100) })
            using (var request = new HttpRequestMessage(HttpMethod.Get, "https://localhost.invalid/"))
            {
                await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, CancellationToken.None).ConfigureAwait(false);
            }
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
                await Tasks.TimeoutAsync().ConfigureAwait(false);
            }
            else
            {
                await Task.Yield();
                WriteObject("completed");
            }
        }
    }
}

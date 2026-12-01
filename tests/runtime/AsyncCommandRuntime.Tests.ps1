# ----------------------------------------------------------------------------------
# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.
# ----------------------------------------------------------------------------------
param(
    [string]$RuntimePath = (Join-Path $PSScriptRoot '..\..\powershell\resources\psruntime\AsyncCommandRuntime.cs'),
    [string]$TransportPath = (Join-Path $PSScriptRoot '..\..\powershell\resources\runtime\csharp\pipeline\ISendAsync.cs'),
    [string]$JobPath = (Join-Path $PSScriptRoot '..\..\powershell\resources\psruntime\AsyncJob.cs'),
    [string]$RuntimeNamespace = 'Microsoft.Rest.ClientRuntime'
)

Describe 'HTTP timeout error handling' {
    BeforeAll {
        $support = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'AsyncCommandRuntime.TestSupport.cs') -Raw
        $support = $support.Replace('Microsoft.Rest.ClientRuntime', $RuntimeNamespace)
        $runtime = Get-Content -LiteralPath $RuntimePath -Raw
        $transport = Get-Content -LiteralPath $TransportPath -Raw
        $job = Get-Content -LiteralPath $JobPath -Raw
        Add-Type -TypeDefinition ($runtime + "`n" + $transport + "`n" + $job + "`n" + $support) -IgnoreWarnings -WarningAction SilentlyContinue -ErrorAction Stop
        $assembly = [RuntimeTests.TestAsyncCommandRuntimeCommand].Assembly
        Import-Module -Assembly $assembly -ErrorAction Stop
    }

    AfterAll {
        Remove-Module -Name $assembly.GetName().Name -ErrorAction SilentlyContinue
    }

    It 'turns an HTTP timeout into a faulted task while preserving its exception chain' {
        $task = [RuntimeTests.Tasks]::TimeoutAsync()
        $exception = Test-AsyncCommandRuntime -Task $task -ObserveException

        $task.IsCanceled | Should -Be $false
        $task.IsFaulted | Should -Be $true
        $exception.InnerException | Should -BeOfType ([System.TimeoutException])
        $exception.InnerException.Message | Should -Match 'HttpClient.Timeout'
        $exception.InnerException.InnerException | Should -BeOfType ([System.OperationCanceledException])
        $exception.InnerException.InnerException.InnerException | Should -BeOfType ([System.TimeoutException])
    }

    It 'leaves unrelated canceled tasks unchanged' {
        $source = [System.Threading.CancellationTokenSource]::new()
        try {
            $source.Cancel()
            $task = [System.Threading.Tasks.Task]::FromCanceled($source.Token)
            Test-AsyncCommandRuntime -Task $task -ErrorAction Stop | Should -BeNullOrEmpty
        }
        finally {
            $source.Dispose()
        }
    }

    It 'leaves HTTP cancellation without a nested timeout unchanged' {
        $task = [RuntimeTests.Tasks]::CancellationAsync($false, $false)
        Test-AsyncCommandRuntime -Task $task -ErrorAction Stop | Should -BeNullOrEmpty
        $task.IsCanceled | Should -Be $true
    }

    It 'does not convert cancellation when the command token is canceled even with a nested timeout' {
        $task = [RuntimeTests.Tasks]::CancellationAsync($true, $true)
        Test-AsyncCommandRuntime -Task $task -ErrorAction Stop | Should -BeNullOrEmpty
        $task.IsCanceled | Should -Be $true
    }

    It 'preserves all exceptions from a faulted task' {
        $first = [System.InvalidOperationException]::new('first failure')
        $second = [System.ArgumentException]::new('second failure')
        $source = [System.Threading.Tasks.TaskCompletionSource[object]]::new()
        $source.SetException([System.Exception[]]@($first, $second))
        $exception = Test-AsyncCommandRuntime -Task $source.Task -ObserveException

        $exception | Should -BeOfType ([System.AggregateException])
        $exception.InnerExceptions.Count | Should -Be 2
        $exception.InnerExceptions[0] | Should -Be $first
        $exception.InnerExceptions[1] | Should -Be $second
    }

    It 'honors ErrorAction Stop and prevents downstream execution after a timeout' {
        $state = @{ Continued = $false }
        {
            Test-AsyncCommandRuntime -Timeout -ErrorAction Stop
            $state.Continued = $true
        } | Should -Throw
        $state.Continued | Should -Be $false
    }

    It 'emits an error record with ErrorAction Continue instead of silently returning nothing' {
        $commandErrors = @()
        $output = Test-AsyncCommandRuntime -Timeout -ErrorAction Continue -ErrorVariable commandErrors 2>$null

        $output | Should -BeNullOrEmpty
        $commandErrors.Count | Should -Be 1
        $commandErrors[0].Exception | Should -BeOfType ([System.TimeoutException])
    }

    It 'marks an HTTP timeout in a background job as failed instead of completed' {
        $job = [RuntimeTests.Tasks]::BackgroundTimeout()
        try {
            $job.JobStateInfo.State | Should -Be 'Failed'
            $job.Error.Count | Should -Be 1
            $job.Error[0].Exception | Should -BeOfType ([System.TimeoutException])
        }
        finally {
            $job.Dispose()
        }
    }

    It 'preserves a successful empty HTTP response' {
        $response = [RuntimeTests.Tasks]::SuccessAsync().GetAwaiter().GetResult()
        try {
            $response.StatusCode | Should -Be 'OK'
            $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | Should -Be '{"value":[]}'
        }
        finally {
            $response.Dispose()
        }
    }

    It 'continues to marshal successful asynchronous output to the pipeline thread' {
        Test-AsyncCommandRuntime -ErrorAction Stop | Should -Be 'completed'
    }
}

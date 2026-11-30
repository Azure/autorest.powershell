# ----------------------------------------------------------------------------------
# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.
# ----------------------------------------------------------------------------------
param(
    [string]$RuntimePath = (Join-Path $PSScriptRoot '..\..\powershell\resources\psruntime\AsyncCommandRuntime.cs'),
    [string]$RuntimeNamespace = 'Microsoft.Rest.ClientRuntime'
)

Describe 'AsyncCommandRuntime cancellation handling' {
    BeforeAll {
        $support = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'AsyncCommandRuntime.TestSupport.cs') -Raw
        $support = $support.Replace('Microsoft.Rest.ClientRuntime', $RuntimeNamespace)
        $runtime = Get-Content -LiteralPath $RuntimePath -Raw
        Add-Type -TypeDefinition ($runtime + "`n" + $support) -ErrorAction Stop
        $assembly = [RuntimeTests.TestAsyncCommandRuntimeCommand].Assembly
        Import-Module -Assembly $assembly -ErrorAction Stop
    }

    AfterAll {
        Remove-Module -Name $assembly.GetName().Name -ErrorAction SilentlyContinue
    }

    It 'propagates an HTTP timeout when the command token has not been canceled' {
        $task = [RuntimeTests.Tasks]::TimeoutAsync()
        $exception = Test-AsyncCommandRuntime -Task $task -ObserveException

        $task.IsCanceled | Should -Be $true
        $task.IsFaulted | Should -Be $false
        $exception | Should -BeOfType ([System.Threading.Tasks.TaskCanceledException])
        $exception.Message | Should -Match 'HttpClient.Timeout'
    }

    It 'propagates an already canceled task' {
        $source = [System.Threading.CancellationTokenSource]::new()
        try {
            $source.Cancel()
            $task = [System.Threading.Tasks.Task]::FromCanceled($source.Token)
            Test-AsyncCommandRuntime -Task $task -ObserveException | Should -BeOfType ([System.Threading.Tasks.TaskCanceledException])
        }
        finally {
            $source.Dispose()
        }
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
        $commandErrors[0].Exception | Should -BeOfType ([System.Threading.Tasks.TaskCanceledException])
    }

    It 'continues to marshal successful asynchronous output to the pipeline thread' {
        Test-AsyncCommandRuntime -ErrorAction Stop | Should -Be 'completed'
    }
}

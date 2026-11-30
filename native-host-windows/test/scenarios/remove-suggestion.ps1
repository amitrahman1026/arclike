# Remove suggestion scenario: Shift+Delete on a history row in the command bar removes the page
# from Chrome's history, and the bar stays open.
. C:\arclike\src\native-host-windows\test\lib.ps1
$Scenario = "remove-suggestion"
$Page = "https://example.org/arclike-remove-test"

function Get-HistoryCount {
    return @(Invoke-Extension "chrome.history.search({text: 'arclike-remove-test', startTime: 0})").Count
}

try {
    Start-ArclikeSession
    # A page in the history that is not an open tab, so its row is a history row.
    Invoke-Extension "chrome.history.addUrl({url: '$Page'})" | Out-Null
    Wait-Until { (Get-HistoryCount) -eq 1 } -What "the page in the history"

    Open-CommandBar "ctrl+t" "arclike-remove-test"
    Save-Evidence $Scenario "01-history-row"
    Probe keys shift+delete | Out-Null
    Wait-Until { (Get-HistoryCount) -eq 0 } -What "Shift+Delete to remove the page from the history"
    Start-Sleep -Milliseconds 500
    Save-Evidence $Scenario "02-removed"
    # Probe throws when the bar is gone.
    Probe wait ArclikeCommandBar --timeout 1000 | Out-Null
    Assert $true "The command bar stays open after Shift+Delete"

    Probe keys esc | Out-Null
    Probe wait ArclikeCommandBar --gone --timeout 3000 | Out-Null
    Assert ((Get-TabUrls) -notcontains $Page) "Shift+Delete opens no tab"
    Write-Output "remove-suggestion passed"
}
finally { Stop-TestChrome }

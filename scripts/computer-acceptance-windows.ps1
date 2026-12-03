# Disposable desktop target for manual CodeKiln computer-tool acceptance. No user data is saved.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$form = New-Object System.Windows.Forms.Form
$form.Text = 'CodeKiln Computer Acceptance'
$form.ClientSize = New-Object System.Drawing.Size(465, 178)
$form.StartPosition = 'CenterScreen'

$field = New-Object System.Windows.Forms.TextBox
$field.AccessibleName = 'Acceptance draft'
$field.SetBounds(20, 20, 425, 28)
$form.Controls.Add($field)

$button = New-Object System.Windows.Forms.Button
$button.Text = 'Record test click'
$button.SetBounds(20, 63, 145, 32)
$form.Controls.Add($button)

$status = New-Object System.Windows.Forms.Label
$status.Text = 'Accepted test clicks: 0'
$status.SetBounds(20, 115, 425, 28)
$form.Controls.Add($status)

$script:clicks = 0
$button.Add_Click({
    $script:clicks++
    $status.Text = "Accepted test clicks: $script:clicks"
})
$form.Add_Shown({ $field.Focus() | Out-Null })
[System.Windows.Forms.Application]::Run($form)

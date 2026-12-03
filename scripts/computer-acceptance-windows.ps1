# Disposable desktop target for manual CodeKiln computer-tool acceptance. No user data is saved.
param(
    [string]$Title = 'CodeKiln Computer Acceptance',
    [ValidateSet('none', 'mouse', 'escape')][string]$Interrupt = 'none'
)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$form = New-Object System.Windows.Forms.Form
$form.Text = $Title
$form.ClientSize = New-Object System.Drawing.Size(465, 380)
$form.StartPosition = 'CenterScreen'

$field = New-Object System.Windows.Forms.TextBox
$field.AccessibleName = 'Acceptance draft'
$field.SetBounds(20, 20, 425, 28)
$form.Controls.Add($field)

# Opt-in test-only foreign input: the monitor must exclude agent-marked events,
# but detect these unmarked ones. No key contents are logged or saved.
if ($Interrupt -ne 'none') {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AcceptanceInput {
    [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x, y; public uint data, flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct Key { public ushort vk, scan; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct Value { [FieldOffset(0)] public Mouse mouse; [FieldOffset(0)] public Key key; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Value value; }
    [DllImport("user32.dll")] static extern uint SendInput(uint n, Input[] inputs, int size);
    public static void Move() { var input = new Input(); input.value.mouse.x = 1; input.value.mouse.flags = 1; SendInput(1, new[]{input}, Marshal.SizeOf(typeof(Input))); }
    public static void Escape() { var down = new Input(); down.type = 1; down.value.key.vk = 0x1B; var up = down; up.value.key.flags = 2; SendInput(2, new[]{down, up}, Marshal.SizeOf(typeof(Input))); }
}
'@
    $script:interruptedOnce = $false
    $script:inputTimer = New-Object System.Windows.Forms.Timer
    $script:inputTimer.Interval = 50
    $script:inputTimer.Add_Tick({
        $script:inputTimer.Stop()
        if ($Interrupt -eq 'escape') { [AcceptanceInput]::Escape() }
        else { [AcceptanceInput]::Move() }
    })
    $field.Add_TextChanged({
        if (-not $script:interruptedOnce -and $field.Text.Length -ge 3) {
            $script:interruptedOnce = $true
            $script:inputTimer.Start()
        }
    })
}

$button = New-Object System.Windows.Forms.Button
$button.Text = 'Record test click'
$button.SetBounds(20, 63, 145, 32)
$form.Controls.Add($button)

$status = New-Object System.Windows.Forms.Label
$status.Text = 'Accepted test clicks: 0'
$status.SetBounds(20, 115, 425, 28)
$form.Controls.Add($status)

$check = New-Object System.Windows.Forms.CheckBox
$check.Text = 'Acceptance checkbox'
$check.AccessibleName = 'Acceptance checkbox'
$check.SetBounds(20, 155, 220, 28)
$form.Controls.Add($check)

$choice = New-Object System.Windows.Forms.ComboBox
$choice.AccessibleName = 'Acceptance choice'
$choice.DropDownStyle = 'DropDownList'
$choice.SetBounds(20, 195, 220, 28)
$null = $choice.Items.AddRange(@('Alpha', 'Beta', 'Gamma'))
$choice.SelectedIndex = 0
$form.Controls.Add($choice)

$picture = New-Object System.Windows.Forms.Panel
$picture.SetBounds(20, 240, 425, 48)
$picture.BackColor = [System.Drawing.Color]::White
$picture.Add_Paint({
    param($sender, $eventArgs)
    $eventArgs.Graphics.DrawString('Picture-only marker 7391', $form.Font, [System.Drawing.Brushes]::Black, 8, 12)
})
$form.Controls.Add($picture)

$drop = New-Object System.Windows.Forms.Label
$drop.Text = 'Acceptance file drop: 0'
$drop.AccessibleName = 'Acceptance file drop'
$drop.AllowDrop = $true
$drop.BorderStyle = 'FixedSingle'
$drop.SetBounds(20, 310, 425, 40)
$drop.Add_DragEnter({
    param($sender, $eventArgs)
    if ($eventArgs.Data.GetDataPresent([System.Windows.Forms.DataFormats]::FileDrop)) {
        $eventArgs.Effect = [System.Windows.Forms.DragDropEffects]::Copy
    }
})
$drop.Add_DragDrop({
    param($sender, $eventArgs)
    $files = $eventArgs.Data.GetData([System.Windows.Forms.DataFormats]::FileDrop)
    $sender.Text = "Acceptance file drop: $($files.Length)"
})
$form.Controls.Add($drop)

$script:clicks = 0
$button.Add_Click({
    $script:clicks++
    $status.Text = "Accepted test clicks: $script:clicks"
})
$form.Add_Shown({ $field.Focus() | Out-Null })
[System.Windows.Forms.Application]::Run($form)

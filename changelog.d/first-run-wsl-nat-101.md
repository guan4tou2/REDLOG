- **First run says when WSL commands arrive late (#101).** On Windows with WSL
  in NAT or unset networking, "Record my WSL …" now shows the same reminder as
  the WSL distro list in Settings: commands arrive within a minute, a terminal
  outside RedLog loses their output, and the `.wslconfig` fix. Mirrored
  networking, or a failed read, shows nothing.

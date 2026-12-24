- **Loot detection finds AD and SSH credentials.** Captured output is now
  checked for NetNTLMv2 responses (Responder, ntlmrelayx), Kerberoast
  (`$krb5tgs$`) and AS-REP (`$krb5asrep$`) hashes, SAM and NTDS account lines
  (`user:rid:LM:NT:::` from secretsdump or nxc), whole OpenSSH private keys and
  PuTTY `.ppk` keys. Each one is a loot row linked to the command that printed
  it, and an export masks it as it masks other loot. Two OpenSSH keys of one
  type are now two values; before, only the header and first line were kept,
  and those are the same for every such key. (#176)

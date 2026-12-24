- **An attached Nmap, ffuf or nuclei file shows its rows.** When the file
  attached with `redlog attach` or the Evidence page is Nmap XML, ffuf JSON
  or nuclei JSONL/JSON, its inspector lists the tool's own fields. Nmap rows
  show host, port, protocol, state, service and version. ffuf rows show URL,
  status, length and words. nuclei rows show template, matched-at and the
  template's own severity. RedLog adds no rating. A command whose recorded
  line names the file with `-oX`/`-oA`, `-o`, `-je` or `-jle` is shown and is
  one click away. The first 500 rows are shown, and the rest are counted. The
  inspector also says when the file was larger than what was read, when it
  ends inside a record, or when some records could not be read. The saved
  copy and its row are unchanged. (#176)

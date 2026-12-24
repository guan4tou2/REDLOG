- **The AI conversation says who said what.** Each turn in the AI reading is
  labelled as the user prompt, the assistant reply or thinking, next to the
  agent's name. Thinking stays folded and shows its length until it is opened.
  A tool call reads as `$ <command>` for a shell tool and `<Tool> <path>` for a
  file tool. Its other input fields are listed by name below it, and text keeps
  its line breaks. A copied step keeps every field. Linking a tool call to the
  shell command it ran is still open. (#15)

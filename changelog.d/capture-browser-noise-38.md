- **RedLog's capture browser stops asking Google about forms.** Chrome sent
  an autofill lookup (`content-autofill.googleapis.com`) for each form a page
  showed, recorded as out-of-scope traffic. RedLog's own profile now turns
  that lookup off; local autofill still works. (#38)

- **Cleanup to-dos (Spec 081).** A marker can now be a cleanup to-do: something
  to undo before the test ends, such as an uploaded webshell or a created
  account. It is an ordinary chained marker with `category: "cleanup"`, written
  only from the app; the local API, agent tools and the handoff folder refuse
  the field. A Markdown export lists the to-dos with their latest amendment,
  through the same preview, masking and withholding as every export. The form
  that writes one comes with UI v2's Feed.

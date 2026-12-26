- **A pasted screenshot that could not be saved says so.** After the Undo
  window of "Image pasted" closes, the Screenshots and Evidence pages check
  once whether RedLog saved the image. If the save failed (for example the
  project became read-only), an error toast says "The pasted screenshot
  couldn't be saved". A paste still being written when the project closes is
  now counted among the pastes the close log reports as not written.

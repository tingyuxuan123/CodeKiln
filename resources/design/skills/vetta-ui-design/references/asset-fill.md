# Fill missing image assets (补素材)

When creating or editing a canvas design, decide which images are worth adding
and secure those assets before composing the final frames. For an existing frame,
inspect it as rendered first. Decide what each image does, its display ratio,
subject position and space for live text. Reuse assets or leave space empty
when that works better. If the user only asked for a review, give suggestions
without sourcing images or changing the design.

- **Own image:** use the user-selected file under `assets/` (the frame menu can
  import one). Don't send the upload to an image provider just to place it.
- **Find a picture:** use `vetd_assets` to find and save the chosen image with its
  credit. Use authentic imagery for factual items such as products and screenshots.
- **Generate an original asset:** if `generate_image` is available, use it
  directly when a needed slot calls for a bespoke scene, texture or illustration.
  Don't ask for separate consent unless required by the existing tool approval
  flow. Respect a user-specified source or a request not to generate. If the tool
  is unavailable, use an appropriate existing or real image, or say what's missing.
  Generate artwork without baked-in copy or controls. Copy the returned workspace
  file into `assets/` via permitted local operations; never auto-retry or use a
  remote URL in the frame.

If the user specifies a picture but not its intended slot, ask if the placement
is unclear. Import each image with a relative path so it can be replaced
independently of live text and controls. For a fill-only request keep the layout
and other frames unchanged, and verify the frame you changed.

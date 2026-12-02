# SDEditor
*desktop-first browser-based editor for `StatDescriptions.zip` (stat translation).*
Use a desktop or laptop browser with a keyboard and mouse or trackpad. Mobile phones and tablets are unsupported.
If `pages.dev` is hard to reach, use the [poemaid.com mirror](<https://sdeditor.poemaid.com/>). You can also clone the [repo](<https://github.com/peter-pakanun/SDEditor>) and run it locally.

## How to use
[**Full Editor Guide**](#)
1) Open the [**web app**](<https://sdeditor.pages.dev/>) or the mirror and pick your target language and settings
2) Import `StatDescriptions.zip` using the 📦 Import Next Version button
3) Click any row or use `F1/F2` hotkey to edit
4) While editing, use `Ctrl + Space` (VS Code's primary binding) to open the autocomplete menu
5) After you are done, click on 💾 to export `StatDescriptions_Translated.zip` and submit your work
> Your drafts and pending uploads stay in your browser at the address you used. On the other address, sign in with the same account to access work already synced to your team.
## Keyboard shortcuts
- **Ctrl + Space (default; VS Code primary):** during editing to open the autocomplete menu. SDEditor leaves keys to any active IME composition, including Japanese, Chinese, and Korean. The binding can be changed to the VS Code alternative **Ctrl + I** or disabled in Settings. A literal ASCII `[` also opens the menu after an IME commits it; localized punctuation such as Japanese `「` remains normal text. Existing saved shortcut choices are preserved after an update.
  - **Autocomplete menu:** while it’s open, **Ctrl + Enter** will jump to/edit the matching Dictionary entry, or create one (and focus the right Replace field)
  - **When you’re done:** use the configured autocomplete shortcut again (or `[`) to use the entry you just created; this returns to the translation field
- **Ctrl + S:** save the current file
- **Ctrl + F:** focus on the search bar
- **F1** / **F2** or **Ctrl + Comma** / **Ctrl + Period**: move to the previous/next file, saving the current file if it has changes
- **Highlighted text**: in the source file there is a highlighted text that you can interact with
  - **Click:** on the highlighted text to paste it down, replacing the current selection
  - **Ctrl + Click:** on the highlighted text to jump to the Dictionary entry (or create it if it doesn't exist)
  - **Alt + Click:** on the highlighted text to copy it
  - **Alt + number:** paste the highlighted text down by the order number, replacing the current selection
## Threads
:bug: [Bug Reports / Feature Requests](#)
:pencil: [Patch Notes](#)

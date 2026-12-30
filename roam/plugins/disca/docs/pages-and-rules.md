# Disca Pages and Hard Rules

How Disca stores its identity, notes, wake words, and owner-locked rules in Roam Pages while keeping transport state private on disk.

## Owner-locked Hard Rules vs. Working Rules

- **Hard Rules** live on `DiscaKind` (`hardRules`) and are editable only by an admin (`configure` tick, `for: "people"`). They reload live on every turn and supersede Working Rules and chat instructions.
- **Working Rules** live in a Roam Page (`pi.markdown-documents.document`) alongside `Identity`, `Members`, `Curious`, `Emoji`, and `Wake Words`. Both you and people with access to your session can edit those 6 Pages with `pi__markdown_documents__document__read`, `edit`, and `write`.
- `Identity` and `Working Rules` are cached for the current context window so edits do not break the prompt cache. `Wake Words` refreshes on demand with a short timestamp TTL.

## Dreams in Vault

In **Name, time zone, naps and dreams**, turn on **Save new dreams as Roam documents** for this bot home. Each nap can add one dated Markdown document. People with session access can read it. Rename, edit or delete it like any other document. The private journal stays separate. At wake, you learn only whether you made a new dream. Don’t open or share it on wake.

Turn off **Dreams** and save to stop creating dreams. Turning off just the document switch returns future dreams to disk. Moving the bot to a different home also resets that switch.

**Import past dreams** is a separate, manual copy for Pi owners. Choose the bot’s home folder. The importer reads text files directly under `.disca/dreams/` and `vault/dreams/`. It uses a leading YYYY-MM-DD date or the file’s modification date in UTC. Identical content is skipped while the imported document exists, even after edits or renames. A deliberate reimport can restore deleted dreams. Neither startup nor naps import files.

## What stays private on disk

- `<home>/.disca/discord.sqlite` (bookmarks, handles, delivery receipts, queue)
- `<home>/.disca/live-assets/` (cached Discord attachments and link index)
- `<home>/.disca/dreams/` (local dreams unless you explicitly import them)
- `<home>/.pi/skills/` (starter and custom skills read by `pi.prompt.skills`)

## Migrating an existing disk setup

Existing bots keep reading their local `settings.files` and `wakeWordsFile` until migrated. An admin can run **Import local files to Roam Pages** from Disca's Settings page:

- Copies `DISCA-RULES.md` (into `hardRules`, overflowing past 16,000 characters into `Working Rules`), `DISCA.md`, `TODO.md`, `vault/members/`, `vault/curious/`, `vault/emoji.md`, `vault/wake-words.txt`, and any other `vault/*.md` files into Roam Pages.
- Strict safety limits: absolute folder paths only, symlinks escaping the home folder are rejected, 128 KB per file, 50 files max.
- Idempotent and non-destructive: never overwrites existing Roam Pages or non-empty Hard Rules, and never deletes local disk files.

# Chat Commands System

## Overview

Interactive command system for message operations with visual selection. Commands are prefixed with `:` and processed by `parseAndDispatchChatCommand()`.

## State Management

### ChatState Properties

```typescript
interface ChatState {
	selectedMessageId?: string; // the message, not its position, which changes
	isSelectionMode: boolean; // the keys work on the messages
	// other existing properties...
}
```

### State Flow

1. **Selection**: `Tab` or `:select` → `isSelectionMode: true`, the last message on screen is selected
2. **Navigation**: `↑`/`↓` or `j`/`k` change `selectedMessageId`
3. **Action**: `r`, `a`, `d` and `Enter` work on the selected message; `:`, or `Enter` when there is nothing to open, goes back to the composer and keeps the selection for a command
4. **Cleanup**: `Esc` and the commands clear `selectedMessageId`

## Available Commands

| Command            | Description                                          | Selection Required | In Requests |
| ------------------ | ---------------------------------------------------- | ------------------ | ----------- |
| `:select`          | Move to the messages                                 | No                 | Yes         |
| `:reply <text>`    | Reply to the selected message                        | Yes                | No          |
| `:react [emoji]`   | React to the selected message                        | Yes                | No          |
| `:unsend`          | Delete the selected message                          | Yes                | No          |
| `:upload <path>`   | Upload a file                                        | No                 | No          |
| `:view [number]`   | Open a photo, video or reel, or play a voice message | No                 | Yes         |
| `:download [path]` | Download the selected media                          | Yes                | Yes         |
| `:accept`          | Accept a message request                             | No                 | Yes         |
| `:settings`        | Change the settings                                  | No                 | Yes         |
| `:k` / `:j`        | Scroll up or down by 75% of the viewport             | No                 | Yes         |
| `:K` / `:J`        | Jump to the top or bottom                            | No                 | Yes         |

### Results

A handler returns a text to show, nothing, or `{notDone: reason}`. In the last case the command goes back to the composer so that it can be corrected, and the reason is shown.

Commands work in a request that is not accepted yet only with `isAllowedInRequests: true`. New commands that the other person would notice must leave it out.

## Autocomplete System

To enhance user experience, an autocomplete system will be implemented, providing suggestions for file paths. This system is designed to be extensible for other types of autocompletion in the future.

### File Path Autocomplete

This feature assists users in finding and inputting file paths directly in the chat input, triggered by a special character combination.

#### **1. Triggering Mechanism**

- Autocomplete is triggered when the user types a space followed by `#` and begins typing a path (e.g., `:upload #p` or simply ` #p`).
- The system will use the text immediately following the `#` as the query for file path suggestions.

#### **2. UI Component (`AutocompleteView`)**

- A new component, `AutocompleteView`, will be responsible for rendering suggestions.
- It will appear directly **below** the main chat input box.
- It will display a vertical list of matching file and directory names.
- The currently highlighted suggestion will have a distinct background color.
- Directory names in the suggestion list will be appended with a `/` (e.g., `source/`) to denote they are directories and allow for easier traversal.

#### **3. State Management (`ChatView`)**

- The main `ChatView` will manage the autocomplete state. A possible structure for the state would be:
  ```typescript
  interface AutocompleteState {
  	isActive: boolean;
  	suggestions: string[];
  	selectedIndex: number;
  	triggerPosition: number; // The cursor position where '#' was typed
  	query: string; // The text after '#' used for filtering
  }
  ```
- On input change, the view will check for the `#` pattern to activate or update the autocomplete state.

#### **4. Suggestion Logic (`utils/autocomplete.ts`)**

- A new `getFilePathSuggestions(query: string): Promise<string[]>` function will be created in a new `utils/autocomplete.ts` file.
- This function will perform a case-insensitive search on the file system based on the `query`.
- **Path Resolution**: It will support:
  - **Relative paths**: (e.g., `source/`, `../`) relative to the current working directory.
  - **Absolute paths**: (e.g., `/Users/`).
  - **Home directory**: `~/` will be expanded to the user's home directory.
- It will use Node.js's `fs` module for all file system lookups.

#### **5. Keyboard Interaction**

- When the `AutocompleteView` is active, the following keys will be handled by the input component:
  - **`ArrowDown`**: Moves the selection down the list (and loops back to the top).
  - **`ArrowUp`**: Moves the selection up the list (and loops back to the bottom).
  - **`Tab` or `Enter`**: Accepts the currently selected suggestion. The text from the trigger (`#<query>`) will be replaced with the completed path (`#<suggestion>`). Note that `Enter` is locked to only handle acceptions when autocomplete is active; otherwise, it sends the message.
  - **`Escape`**: Deactivates autocomplete and closes the suggestion list without making a change.

### Command Autocomplete

This feature provides in-line suggestions for chat commands, triggered by the `:` character.

#### Triggering Mechanism

- Autocomplete is triggered when the user types `:` at the beginning of the input.
- The system will use the text immediately following the `:` as the query for command suggestions.

#### Suggestion Logic

- A new function, `getCommandSuggestions(query: string)`, will be added.
- This function will import the `chatCommands` object and filter commands whose names start with the `query`.
- It will return an array of objects, each containing the command's `name` and `description`.

#### State Management (Input Box)

- The `AutocompleteState` will be updated to differentiate between `command` and `filePath` suggestions to handle different triggers and display formats.
- The `handleInputChange` function will be expanded to detect the `:` trigger at the start of the input and fetch command suggestions.
- `handleAutocompleteSelection` will be updated to replace the partial command (e.g., `:he`) with the selected command name (e.g., `:help `).

## Message Preprocessing

Before a message is sent to a thread, it will pass through a preprocessing step to handle special syntax for file embedding and emojis. This logic will be encapsulated in a `preprocessMessage` function that is called from the `InputBox`'s `onSend` handler.

### Preprocessing Flow

The `preprocessMessage` function takes the raw text in input box, checks if it contains any special syntax, and processes it accordingly, either modifying the text or triggering additional actions (like file uploads), then returns the final text to be sent.

### 1. File Path Handling (`#<path>`)

- **Syntax**: `#path/to/your/file.ext`
- **Text Files** (e.g., `.txt`, `.md`, `.js`, `.ts`, `.json`):
  - The content of the specified file will be read from the filesystem.
  - The `#<path>` string in the message will load the file's content and append it to the end of message text, preserving the `#<path>` string's position.
- **Image Files** (e.g., `.png`, `.jpg`, `.jpeg`, `.gif`):
  - For each image path found, the `client.sendPhoto()` method will be called for the current thread.
  - The `#<path>` string will be removed from the message text.
  - If the message contains only image paths, no text message will be sent.
  - If the message contains text and image paths, the images will be uploaded, and the remaining text will be sent as a separate message.
  - If an image can't be uploaded nothing else is sent, and the message goes back to the composer.
- **Drag-and-drop**: If the whole message is a single absolute path to an existing file (as inserted by dropping a file onto the terminal, either with spaces escaped as `\ ` or wrapped in single or double quotes), it is rewritten to the `#"<path>"` form before the rules above apply. Paths inside other text are not affected.

> NOTE: For those interested, this design follows directly from Gemini CLI's UX, but we modified where text files are added. For AI, it doesn't matter if you just replace `#<path>` with the file content inline. But for human users, we're more used to seeing the file content as an "appendix" and referencing the file content with the file path. This is an intentional UX choice.
> since instagram uses `@' for mentions we are using `#` for triggering.

### 2. Emoji Handling (`:emoji_name:`)

- **Syntax**: `:smile:`, `:fire:`, etc.
- **Action**:
  - All occurrences of the `:emoji_name:` pattern will be replaced with a static placeholder emoji (e.g., `✨`).
  - This is a placeholder for a future implementation that could map names to actual emoji characters.
  - Example: `Hello world :wave:` becomes `Hello world ✨`

# Typing in a terminal from a phone (Live mode)

On a phone the terminal has its own text field, "Type here", under the screen (tapping the terminal focuses it). What changes in the
field is sent to the shell as a difference: the new characters, or Backspaces for what went away. Suggested words, accents and corrections
the keyboard makes while you type therefore arrive once and correctly. Enter sends a carriage return; the key row (Esc, Tab, arrows,
Ctrl, ^C...) works as before. On a computer nothing changed: the terminal takes the keyboard itself.

**Why:** found on a real Android phone (Xiaomi, Gboard), 2026-12-14. Typing straight into xterm.js made the keyboard rewrite the whole word
it was composing and xterm sent everything again: "obri" → "obrigado" sent 16 Backspaces and the whole line a second time, and "abcd" →
"ABCD" came out as `ABCD ABCD`. With the field and the difference, the same typing produced `echo olá mundo ação obrigado ` and the right
output. The idea is Orca's Live mode (a field whose changes are sent as a diff); the code is written here.

Limits: tried with one keyboard (Gboard) and one phone; swipe typing and voice typing were not tried; the field clears itself after 200
characters or on Enter (what it held is already in the terminal).

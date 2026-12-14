# Dictating a prompt

A **Dictate** button sits above the prompt on Home and above the message box in a run's chat. Tap it (a microphone icon), speak, tap again to stop. What you say
is added after the text already there, as it is recognised. It is hidden when the browser cannot dictate or the page is not HTTPS.

**Where the audio goes:** it uses the browser's own recognizer (the Web Speech API). In Chrome the audio is sent to Google's speech service
and Manta never sees it; Safari and others differ. Because of that, the first tap shows this notice and asks to continue; nothing listens
before the answer. The language is the browser's.

Not built: a recognizer that runs on your own computer (what Orca does), a way to dictate into the terminal, and a setting to turn the button
off. Android keyboards also have their own microphone, which works in any field.

Tried on 2026-12-14 on a Xiaomi with Chrome over HTTPS: the notice, the microphone permission and a spoken word with an accent ("Alô") all worked. Longer sentences and other languages were not measured.

# How Engine works
Five short stories, read from top to bottom. "Engine" here is the Mac app and the daemon behind it. The model is the one you chose, in the cloud or on your Mac.

## You ask aloud
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/how-it-works/dark/voice.png">
  <img src="images/how-it-works/light/voice.png" alt="Sequence: you talk, the voice worker returns your words, Engine adds what it remembers, the model answers, and you hear it sentence by sentence">
</picture>

Speech starts before the whole answer is ready, and you can interrupt it. With Cloud voice, a service you chose hears or speaks instead of the voice worker.

## It remembers
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/how-it-works/dark/remember.png">
  <img src="images/how-it-works/light/remember.png" alt="Sequence: messages are saved, the model picks a few facts, Engine checks and saves them, and a fact you delete is erased">
</picture>

Facts are picked out after the conversation goes quiet, and only if you turned that on. A deleted fact leaves a mark without its text, so Engine does not learn the same words again.

## It acts in another service
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/how-it-works/dark/action.png">
  <img src="images/how-it-works/light/action.png" alt="Sequence: the model asks for an action, Engine shows a card with what will be sent, and calls the connector only after you allow it">
</picture>

Actions that a service marks as read-only run without a card. You can change this for each action in Settings.

## It works in the background
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/how-it-works/dark/background.png">
  <img src="images/how-it-works/light/background.png" alt="Sequence: a task asks the model for the next step, saves it, asks you when needed, runs it and saves the result until it is done">
</picture>

Every step is saved before it runs, so a task survives a restart. How often it asks depends on the mode: Manual, Auto or Bypass.

## It reminds you
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/how-it-works/dark/reminder.png">
  <img src="images/how-it-works/light/reminder.png" alt="Sequence: at the set time Engine checks whether it may speak and shows a silent card, which it reads aloud if you press Say it">
</picture>

Engine speaks first only if you allowed it and it is sure that you are not on a call, sharing the screen or in Focus. The Mac app cannot check all of that yet, so today a reminder is a card. "Say it" appears once you allow speaking first, and needs voice on.

---
The pictures are drawn from [how-it-works.c4](diagrams/how-it-works.c4) with [LikeC4](https://likec4.dev). Edit that file and run `bun run diagrams`. Why it works this way is in the [ADRs](../orchestration/docs/adr/README.md).

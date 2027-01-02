# Demo recording script (Ops-R8)

A recording of at most 3 minutes for the portfolio. Record against the **test** setup, with
shadow mode on. Have three windows ready side by side: the app's review queue, Slack (showing
#urgent and #triage-alerts) and a terminal in the project folder.

**Before recording:**
- Sign in as the office manager.
- Run `npm run dev`, or use the deployed test site.
- Check that #urgent and #triage-alerts are visible in Slack.
- Close the Next.js dev overlay badge, if it's showing.

## 0:00 to 0:15: What this is

> "This is myTriage, a request triage agent I built for Quillmoor Home Services. Quillmoor is a
> made-up plumbing, heating and electrical company, and every message you'll see was invented
> for this demo. The agent reads each request, labels its type and urgency, posts emergencies to
> Slack, writes to the CRM, and puts anything doubtful in front of the office manager."

## 0:15 to 0:50: A "no heat" message and its Slack alert

1. Open `/contact`, the website form. Enter the name **Helen Park**, the email
   **helen.park@example.com**, and the message:
   > We have no heat at all since last night and it's 15 degrees outside. Two kids at home. 41 Cedar St, Braintree.
2. Send it. Switch to Slack: the post appears in **#urgent** within a few seconds, marked *Unreviewed*.
   > "'No heat' is one of the safety rules, so it posts at once, even during the trial when
   > everything else waits for review. The post has no phone number or full address: just the town and a link."
3. Click the link. It opens the message in the review screen. Point out the highlighted words and
   the "Why this is here" box.

## 0:50 to 1:40: A vague message goes to review and is corrected

1. Send a second form message: name **Tom Reyes**, email **tom.reyes@example.com**, message:
   > Hi, the thing in the basement is making that noise again. Can someone call me?
2. Go to the **Review queue**. Open Tom's message.
   > "The AI can't tell what 'the thing' is, so it gives its best label and its reason. Nothing
   > goes to the CRM until someone has looked."
3. Point to the "AI said" box. Then pick **Repair** and **Non-urgent** and type the note
   *"Furnace blower, he called before"*. The button changes to **Correct and send on**, with a line
   saying what will happen. Click it.
4. Open **Decision log**: the correction is there, with the AI's label next to the final one.
   > "Every correction is logged. That's how I measure whether the trial can end."

## 1:40 to 2:20: The AI is switched off: the message is kept and an alert arrives

In the terminal:

```sh
npm run drill -- ai
```

> "Now OpenAI goes down. The drill sends two messages with the AI switched off: a gas leak and a
> dripping tap."

- Slack **#urgent**: the gas message posts anyway, labeled by the safety rules.
- Slack **#triage-alerts**: after three failed tries, "A message was set aside after three failed
  tries" arrives. The drill skips the 1- and 2-minute waits between tries.
- The terminal shows each check passing.

> "No message is lost. Both are saved and waiting for review, the emergency still reached on-call
> staff, and the person looking after the system got an alert."

## 2:20 to 2:55: The accuracy report, with the misses

```sh
npm run eval -- held_back_v3
npm run eval:history
```

> "This is the accuracy test: messages the AI never saw while I was tuning it, labeled against
> answers I wrote in advance. Today: no missed urgents, no false alarms, every type right. The
> history shows where it went wrong. Prompt version 3 missed two urgent messages, P09 and P10,
> and got P04's type wrong. I fixed those before version 7, and a missed urgent blocks any change
> from shipping."

Scroll the history to the **label-v3 held_back_v3** line so the misses are on screen.

## 2:55 to 3:00: Close

> "Setup guide, failure drill and cost, about 18 cents per thousand messages, are in the repo. Thanks."

**After recording:**
- Helen's and Tom's messages, and the drill's messages, stay in the test database as sample data.
- The drill's HubSpot note goes to the test account only.

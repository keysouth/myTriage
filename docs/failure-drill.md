# Failure drill (Ops-R4)

Run 2027-01-02 04:27 UTC with `npm run drill`, tag `DRILL-202701020427`. **Passed.**

Each outside service was switched off in turn (replaced by a stand-in that fails the way an outage
does) while the others stayed on: the real OpenAI, HubSpot test account, Slack test workspace and
Resend email. The CRM outage's "one day" was fast-forwarded by changing the first failure time.

| Service off | Check | Result | |
|---|---|---|---|
| AI | Messages saved | both saved | ✅ |
| AI | Safety rules still label an emergency urgent | gas message: Urgent, review: ai_unavailable | ✅ |
| AI | The emergency still posts to #urgent | posted, marked Unreviewed | ✅ |
| AI | After three failed tries: set aside and an alert sent | alert via slack | ✅ |
| CRM | Message saved and labeled | saved and labeled by the AI | ✅ |
| CRM | The CRM write waits to be retried | status queued, 1 tries, last error: HubSpot unreachable (drill: switched off) | ✅ |
| CRM | After a day an alert is sent | alert via slack | ✅ |
| CRM | When the CRM is back, the record is written once | note written | ✅ |
| Slack | Message saved and labeled urgent | saved, urgent | ✅ |
| Slack | The post is tried three times, then kept for later | 3 tries, status queued | ✅ |
| Slack | The urgent message is emailed to the office manager | sent via email | ✅ |
| Slack | When Slack is back, it posts once | posted | ✅ |

The company is made up (Quillmoor Home Services) and the messages were invented.

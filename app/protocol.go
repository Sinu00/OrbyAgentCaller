package main

import "fmt"

// The call protocol the agent follows. It learns the rules from the opening
// message of its first call (and again whenever rulesVersion changes); every
// other call starts with a short opener saying which mode the call is in.

const (
	callStarted  = "📞 CALL STARTED"
	callEnded    = "📞 CALL ENDED"
	callMark     = "📞" // an agent message starting with this rings the phone
	rulesVersion = 3
)

func rules() string {
	return fmt.Sprintf(`1. When I send "%s", we're on a live voice call. The opener says which kind:
   • voice mode: I talk to you in voice notes (English, Malayalam or a mix) and you reply only with short voice notes, in the language I'm speaking.
   • text mode: my messages are my speech transcribed, so expect small mistakes, and you reply in short plain text that my phone reads aloud.
2. Keep replies short (1-3 sentences) and conversational, like a phone call. No lists, links or emoji.
3. If you couldn't hear or understand something, ask me to repeat it.
4. The call lasts until I send "%s". After that, go back to texting normally.
5. If you ever want to call me (a reminder, something urgent, or something easier to say than type), start your message with %s and my phone will ring.`,
		callStarted, callEnded, callMark)
}

func modeLine(mode string) string {
	if mode == "fast" {
		return "(text mode: my messages are transcribed speech; reply in short plain text, it's read aloud)"
	}
	return "(voice mode: I'll talk in voice notes; reply with short voice notes; ask me to repeat if unclear)"
}

// opening is the message that starts a call.
func opening(mode string, incoming, withRules bool) string {
	reply := "voice note"
	if mode == "fast" {
		reply = "text reply"
	}
	if !withRules {
		if incoming {
			return fmt.Sprintf("%s I answered your call. %s", callStarted, modeLine(mode))
		}
		return fmt.Sprintf("%s %s Pick up like you would with me: say hi and bring up something from our recent chats.", callStarted, modeLine(mode))
	}
	head, pickUp := callStarted, fmt.Sprintf(
		`Now pick up: greet me with a short %s, the way you'd answer a call from me, and bring up something from our recent chats so it feels like us. Don't confirm or repeat these rules and don't say "got it".`, reply)
	if incoming {
		head = callStarted + " I answered your call."
		pickUp = fmt.Sprintf(`Now carry on with what you were calling me about, in a short %s. Don't confirm or repeat these rules and don't say "got it".`, reply)
	}
	return fmt.Sprintf("%s %s\n\nThis is the first call from my call app, so here's how our calls work (remember it for every future call):\n\n%s\n\n%s",
		head, modeLine(mode), rules(), pickUp)
}

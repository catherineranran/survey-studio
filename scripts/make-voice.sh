#!/bin/sh
# Records the voice lines of the headset's guided start (src/lib/xr/experimenter.ts,
# VoiceLine) with macOS's built-in speech voices, into public/xr/voice/<lang>/<line>.m4a.
# Fixed recordings, so every respondent hears exactly the same words.
#   usage: FFMPEG=/path/to/ffmpeg sh scripts/make-voice.sh [line …]      (macOS only; without names, all lines)
set -e
cd "$(dirname "$0")/.."
FFMPEG="${FFMPEG:-ffmpeg}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
ONLY=" $* "

line() { # lang voice name text
  case "$ONLY" in "  " | *" $3 "*) ;; *) return 0 ;; esac
  mkdir -p "public/xr/voice/$1"
  say -v "$2" -r 165 -o "$TMP/$1-$3.aiff" "$4"
  "$FFMPEG" -loglevel error -y -i "$TMP/$1-$3.aiff" -af "adelay=120,loudnorm=I=-16:TP=-1.5:LRA=11" -ac 1 -ar 44100 -c:a aac -b:a 64k "public/xr/voice/$1/$3.m4a"
}

line en Samantha sit   "Please sit down on a chair."
line en Samantha look  "Please look straight ahead, and keep your head still for a moment."
line en Samantha nod   "If you can hear my voice, please nod your head."
line en Samantha start "Thank you. The video will start in a moment."
line en Samantha still "Are you still there? Please move your head to continue."
line en Samantha end   "The video has ended. Please take off the headset, and continue on your computer."
line en Samantha testEnd "The headset test is complete. Please take off your headset, and go back to your computer. You will answer some questions there first. Later in the survey, you will be guided to the immersive scenario."

line de Anna sit   "Bitte setzen Sie sich auf einen Stuhl."
line de Anna look  "Bitte schauen Sie geradeaus, und halten Sie den Kopf einen Moment still."
line de Anna nod   "Wenn Sie meine Stimme hören, nicken Sie bitte mit dem Kopf."
line de Anna start "Danke. Das Video beginnt gleich."
line de Anna still "Sind Sie noch da? Bitte bewegen Sie den Kopf, um fortzufahren."
line de Anna end   "Das Video ist zu Ende. Bitte nehmen Sie die VR-Brille ab, und machen Sie am Computer weiter."
line de Anna testEnd "Der Test der VR-Brille ist abgeschlossen. Bitte nehmen Sie die VR-Brille ab, und gehen Sie zurück an Ihren Computer. Dort beantworten Sie zuerst einige Fragen. Später in der Umfrage werden Sie zum immersiven Szenario geführt."

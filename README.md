# AR Companion Booth - prototype v2

A life-size companion stands next to the guest on the same floor line (mirror-booth style).

## Run
    node serve.js
    open http://localhost:8080   (Chrome; allow the camera. Do not double-click index.html)

## Portrait / landscape
- Button top-right, or press O. Portrait = 9:16 centre-crop of the camera (phone-like), landscape = 16:9.
- , and . pan the portrait crop left/right. Stand back so guest + companion both fit.
- Camera mounted sideways on a portrait kiosk? Press R (rotate 90 degrees), or use ?rotate=90.
- Start directly: ?orient=portrait

## Companion types
1) Real person on green screen (most realistic):
   ?video=./models/man.mp4&key=green      (or drag a .mp4 onto the window)
   Transparent WebM:  ?video=./models/man.webm&key=alpha
   Filming tips: head-to-toe in frame, feet visible, even soft light on the green, no green clothes,
   fixed tripod, camera at chest height, 10-30 s loop of him standing naturally. Press K to cycle the key mode.
2) 3D model (.glb): ?model=./models/x.glb  (add &fixyaw=180 if it faces away) or drag & drop.

models/Soldier.glb is only a placeholder. models/test_green.mp4 is a synthetic test clip.

## Keys
SPACE photo | O orientation | R rotate camera | , . pan | [ ] companion height | <- -> distance from guest
S side auto/left/right | 1-9 animation | G floor guide (grid + red floor line) | K key mode | H debug

## Realism features
- Scale and floor line from the guest's feet; companion turns slightly toward the guest.
- Guest cut-out is drawn on top, so shoulders/arms overlap correctly.
- Soft + contact shadow, light/exposure matched to the camera, slight blur to match webcam softness (?soft=0.7).
- window.boothCapture() returns the photo blob (hook for the Electron print queue / QR share).

## Limits
One guest (largest silhouette); companion always beside/behind the guest, never in front.
Tested only with a fake camera in headless Chrome (software rendering), not on a real booth.
Check the licence of every model / clip. Real people (athletes etc.) need written permission.

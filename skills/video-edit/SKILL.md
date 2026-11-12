---
name: video-edit
description: Edit, join, trim, resize and export short videos (TikTok-style clips, anime edits, MP4/H.264). Use whenever the user asks to cut, trim, merge, concatenate, crop, resize, speed up, add or replace audio, add text, or convert a video.
---

# Video editing

## What the user's videos look like (studied from the "Video Format" folder)

All three samples share one spec: MP4, H.264 video (yuv420p), AAC stereo audio at 44100 Hz, 30 fps, 0.5 to 1.5 Mbps, 20 to 60 seconds, with burned-in lyric text and a TikTok watermark in the bottom-right corner.

- format1.mp4: 720x540, 4:3, 37.7 s
- Format2.mp4: 1024x576, 16:9, 58.6 s
- Format3.mp4: 576x576, 1:1, 20.4 s

The sizes differ, so clips cannot be joined as they are. Treat these as the normal input. Keep output in the same family (MP4, H.264, yuv420p, AAC 44100 stereo, 30 fps) so it plays everywhere.

## Rules

1. Never overwrite or delete the original. Write a new file next to it, named like `name_edit.mp4`.
2. Run `ffprobe` on every input first (size, fps, audio present, duration).
3. After the edit, run `ffprobe` on the result and check duration, size and that audio exists. Finish by giving the user the output path.
4. Pick the output size from the clips: use the first clip's size unless the user says otherwise (1080x1920 for vertical TikTok if asked).
5. Do not remove the original creator's watermark or credit unless the user says the video is theirs.

## Concat MCP (use this first for joining and timeline edits)

The Concat video editor is connected as the `concat` MCP server (tools named `mcp__concat__...`). Use it for joining clips, cutting, titles, captions, speed, effects and exporting. Use ffmpeg only for things Concat does not cover (format conversion, audio extraction, GIFs, frame grabs) or if the MCP is not available. Reference: `docs/concat-mcp.md` in the Screen agent folder.

Workflow:
1. `concat_version` once to confirm it is running (mode `headless` is normal).
2. `project_create` in a new folder under `/home/jed/agent-workspace/` (a project is a folder; pass that folder as `path` to every other tool). Set the size and fps with `project_set_video` (match the first clip, 30 fps).
3. `media_probe` then `media_import` each source video. Imported originals are never changed.
4. `clips_add_sequence` to place the clips one after another (or `clip_add` with times). Clips of different sizes are fine here: use `clip_frame` / `clip_transform` to fit each one in the frame instead of normalising with ffmpeg.
5. Edit: `clip_trim`, `clips_split`, `clips_move`, `clip_speed`, `title_add`, `captions_add`, `keyframe_set`, `effect_layer_add`. Use `timeline_read` to check the result and `preview_frame` to look at a frame.
6. `project_save`, then `export_start` and `export_wait`. Save the export as a new file in the workspace and tell the user the path. Check it with `ffprobe`.
7. `project_close` when finished. `edit_undo` fixes a mistake. Edits stay in memory until `project_save`.

The Concat window should not have the same project open (it locks the folder). If a project is refused, use another folder.

## Joining clips with ffmpeg (fallback)

Do not install any other MCP without asking.

Step 1: normalise each clip to the same size, fps, pixel format and audio. This letterboxes (adds bars) instead of stretching:

```
ffmpeg -i in.mp4 -vf "scale=W:H:force_original_aspect_ratio=decrease,pad=W:H:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p" -c:v libx264 -crf 20 -preset medium -c:a aac -ar 44100 -ac 2 -movflags +faststart part_N.mp4
```

Step 2: list the parts in a text file and join without re-encoding:

```
printf "file 'part_1.mp4'\nfile 'part_2.mp4'\n" > list.txt
ffmpeg -f concat -safe 0 -i list.txt -c copy joined_edit.mp4
```

A clip with no audio track needs a silent one first: add `-f lavfi -i anullsrc=r=44100:cl=stereo -shortest` when normalising it. Delete the temporary part files and list.txt afterwards (they are your own temp files, not the user's).

## Common edits

- Trim (accurate): `ffmpeg -ss 00:00:05 -to 00:00:20 -i in.mp4 -c:v libx264 -crf 20 -c:a aac out.mp4`
- Trim (fast, cuts at keyframes): same but `-c copy`
- Resize to 16:9: `-vf "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2"`
- Vertical 9:16 with blurred sides: `-filter_complex "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=30[bg];[0:v]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2"`
- Crop: `-vf "crop=w:h:x:y"`
- Speed up 2x: `-filter_complex "[0:v]setpts=PTS/2[v];[0:a]atempo=2[a]" -map "[v]" -map "[a]"`
- Replace audio: `-i video.mp4 -i music.mp3 -map 0:v -map 1:a -c:v copy -c:a aac -shortest`
- Mute: `-an`
- Extract audio: `-vn -c:a libmp3lame -q:a 2 out.mp3`
- Burn subtitles: `-vf "subtitles=subs.srt"`
- Compress: `-c:v libx264 -crf 26 -preset slow -c:a aac -b:a 96k`
- Grab a frame: `-ss 00:00:03 -frames:v 1 frame.jpg`
- GIF: `-vf "fps=12,scale=480:-1" out.gif`

Always add `-movflags +faststart` to MP4 output and `-y` only for your own new files.

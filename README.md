# Sailing-Software
Building an alternative to ChartedSails, etc. I'm not trying to drop $40 a month just to track some college club sailing.

## What's here so far

- `sailing/fit_reader.py` reads a Garmin `.FIT` activity into a track: time, position, speed (knots) and heading, plus the sail's summary.
- `scripts/preview_map.py` draws a sail on a map as an HTML file, coloured by speed, with a speed over ground timeline underneath (knots, mph or km/h, with optional smoothing). Hover the timeline to see where the boat was.
- `tests/` checks the reader against a real sail (`tests/data/sample_sail.fit`).

## Try it

```
pip install -e ".[dev]"
pytest
python scripts/preview_map.py tests/data/sample_sail.fit
```

Then open `output/sample_sail.html` in a browser.

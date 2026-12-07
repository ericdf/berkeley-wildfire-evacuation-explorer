# How fast "Like 1991" is next to recent fires that burned into towns

Written 2026-12-07 after a reader wrote that the simulator's fire pace is out of date: "1991 is not a good model" given faster fires now (Jennifer Balch's finding that "the average maximum daily growth of wildfire area increased by two hundred and fifty per cent between 2001 and 2020" in the West). Sources are in SOURCE_NOTES FP1–FP10. Research only: no model change, no change to what the simulator shows. The simulator is an educational comparison tool, not a prediction and not an official evacuation plan.

## Findings

1. **By distance in the first hour, the Camp, Tubbs and Marshall fires moved about twice as fast as "Like 1991" does in the model.** Their fronts, or the fire activity the record could locate, were 4.8–6.7 km from ignition 60–100 minutes after it: about 4–5 km/h. In the model, "Like 1991" is a median 1.9–2.4 km downwind at 64 minutes (1.8–2.3 km/h), and the 1991 record gives "more than a mile" (1.6 km) in 64 minutes. The 1991 record conflicts on this: the NFPA report gives 1.67 m/s (6.0 km/h), as fast as the other three.
2. **By area in the first hour, the 2025 Los Angeles fires grew no faster than 1991.** 1991: more than 100 acres 35 minutes after the flare-up. Palisades: about 30 acres at 21 minutes and about 200 at 52. Eaton: 10 acres at 32 minutes and 200 at 68. Camp: 200–300 acres about 50 minutes after ignition.
3. **The fastest first-hour runs crossed canyon, brush or grass before reaching homes.** Camp ran 5 km through the Feather River canyon to Concow, Marshall through grassland toward Superior, Tubbs through wildland toward Santa Rosa. Inside a dense town, NIST could not compute a spread rate for Paradise because of spotting; the fire took 6 hours (08:30 to 14:30) to burn through much of the town. A Berkeley fire starting at the ridge spends its first hour in hill neighborhoods, as 1991 did.
4. **Balch's figure measures something else.** It is the growth in each fire's largest one-day burned area, from daily satellite maps on a 500 m grid, averaged over Western fires. It shows that extreme days are becoming more common. It does not measure a front's speed in its first hour, which is what the pace setting sets.

The comment's conclusion holds for distance: "Like 1991" is not the top of what recent wind-driven fires have done in their first hour. It sits at about half the first-hour pace of Camp, Tubbs and Marshall. Whether to add a faster pace is the maintainer's decision (see the end).

## The comparison

Times are minutes after ignition (or the first report, where that is what the source gives). Distances are from ignition. "Derived" figures are our arithmetic from the source's numbers.

| Fire | First-hour distance | First-hour area | Wind | Source |
|---|---|---|---|---|
| **1991 Oakland-Berkeley Hills** | "more than a mile" (> 1.6 km) at 64 min; NFPA "about 1.67 meters per second" | "more than 100 acres" at 35 min; 790 structures in the first hour (NFPA) | not from a station record | USFA-TR-060; NFPA (FV6, FV7) |
| **Model, "Like 1991"** | median 1.9–2.4 km at 64 min by fire (runs 1.6–2.6 km); 2.6–2.9 km from the 1991 origin | 0.28–0.32 km² (69–79 acres) at 35 min from the 1991 origin | 30–35 mph; sets the fire's shape only | `js/main.js` pace tip; FV9 |
| **Model, "Like 1923"** (the default) | median 0.8–1.1 km at 64 min by fire | — | as above | `js/main.js` pace tip |
| **Camp, 2018** (Paradise) | first structures burning in Concow at 07:25, "5 km (3 mi) from the origin", about 65 min after ignition at about 06:20: 4.6 km/h (derived). NIST's estimate from the origin: 1.1 m/s (4.0 km/h). Spot fires in Paradise at 07:44, 12 km out (84 min); main front at Pentz Rd about 08:30 | 80–120 ha (200–300 acres) at 07:10, about 50 min | gusts over 22 m/s (50 mph); 35 mph sustained in the canyon | NIST TN 2135 (FP2–FP4) |
| **Tubbs, 2017** (Santa Rosa) | satellite detections filled the area up to 6.7 km from ignition at 11:24–11:27 p.m., about 100 min after ignition at 9:45 p.m.: 4.0 km/h (derived); detections to 8.5 km. 17.6 km past Highway 101 by 3:09 a.m. | — | 30–40 m/s over terrain near the origins (modeled) | Coen et al. 2018 (FP5) |
| **Marshall, 2021** (Superior, Louisville) | started "three miles from Superior" about 11 a.m. and reached "the edge of the two towns … in less than an hour": at least 4.8 km/h (derived) | — | gusts 60–100 mph for 10–11 hours | NOAA Research 2024 (FP6); the Sheriff's summary puts the two ignitions about an hour apart (FP7) |
| **Palisades, 2025** | not given | about 10 acres at 14 min, 30 at 21, about 200 at 52; structures starting to ignite in Marquez Knolls about 56 min; 771 acres at 3 h 42 min | NWS gusts 60–90 mph | LAFD After-Action Review (FP8) |
| **Eaton, 2025** (Altadena) | not given; spread east first, and the front crossed Lake Ave into west Altadena after 5 a.m. | 10 acres at 32 min, 200 at 68, 400 at 2 h 11 min, 1,000 at about 10 h 30 min | gusts to 85 mph at 7:00 p.m. | McChrystal Group after-action review (FP9) |

## Limits

- **The distance figures measure different things.** Camp's 5 km is where structures were first burning; Tubbs's 6.7 km is the reach of 1 km satellite detections, which may include spot fires; Marshall's is a journalistic summary. NIST warns that a fire spread rate "may not be a valid metric" where spotting is extensive and gives a "four-fold range" for Camp's run to Paradise (TN 2135, PDF p. 180).
- **Two of the fires had a second ignition.** Camp's second ignition on Rim Road, between Pulga and Concow, at about 06:45 shortens its run to Concow (TN 2135, PDF p. 89). Marshall's two fires started about an hour apart (Sheriff's summary), and the sources do not say which one reached the towns first.
- **Tubbs's paper states two figures.** The abstract says the fire "travelled over 19 km in 3.25 h" (5.8 km/h); the body gives 17.6 km by 3:09 a.m., "an average rate of 3.0 km/h over 5.8 h". The table uses the body's first-hour detection.
- **Winds were stronger than the model's.** These fires burned in gusts of 50–100 mph; the model's wildfires use 30–35 mph, and its head spread rate is calibrated, not computed from wind.
- **Not found:** a first-hour distance for Palisades or Eaton (the sources give area), an official Marshall arrival time at Superior, and an hourly progression map for any of these fires.

## For the maintainer

These are the choices, not recommendations to act on without a decision:

1. **Keep the two paces and say where "Like 1991" stands.** Add a sentence to the pace tip and Assumptions & limits: recent fires (Camp, Tubbs, Marshall) moved about twice as far in their first hour, mostly across wildland or grass.
2. **Add a third pace for that first hour.** In the model this means a head spread rate about twice high severity's for the first hour (about four times medium), checked against Camp's 5 km in about 65 minutes and Tubbs's 6.7 km in about 100. It is a model change: headless and calibration tests, a SOURCE_NOTES calibration entry, and a recheck of the Guided-view questions (P19 rule).
3. **Change nothing.** The comparison passes already run low, medium and high severity.

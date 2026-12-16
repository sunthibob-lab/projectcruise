# Project Cruise

A low-poly 3D city driving game for the browser. It uses **Three.js** for rendering, **Rapier** for rigid-body physics and **Vite** for the dev environment.

Drive one of five cars through a procedural city with signalled junctions, AI traffic (seven vehicle types), pedestrians, parked cars, bus stops and police. Crashes damage the car realistically, nitro gives a boost, and a garage lets you swap cars and colours. Everything runs client-side; there is no server, account or API key.

## Quick start

Requires **Node.js 18+** (developed on Node 22) and a browser with WebGL2.

```bash
npm install
npm run dev            # http://localhost:5173
npm run build          # production build in dist/ (static files, runs from any folder)
npm run preview        # serve the production build
```

## Tests

Headless tests run in plain Node and need nothing else:

```bash
npm run test:physics        # vehicle dynamics bench (19 checks)
npm run test:cars           # all five garage cars: top speed, 0-100, braking, grip, nitro (42)
npm run test:damage         # crash & damage physics (47)
npm run test:traffic        # traffic soak (CARS=30 MINUTES=3 SEED=1; LITE=0 disables simplified physics)
npm run test:traffic-ai     # wrecks, ramming, pedestrians, parked cars, bus stops, passengers, cost
npm run test:pursuit        # police pursuit: chase, busted, escape
npm run test:transition     # simplified <-> full physics switching (no pops)
npm run bench:cars          # like test:cars, and rewrites src/vehicle/car-stats.json
```

Browser tests drive the real game page with Playwright. Start `npm run dev` in one terminal, then in another:

```bash
npm install --no-save playwright && npx playwright install chromium   # once
npm run test:smoke            # loads the game, drives, checks for console errors
npm run test:garage           # garage, car swapping, nitro
npm run test:damage-browser   # crash into a building: HUD, visuals, failure, repairs
npm run test:traffic-browser  # everything together: traffic, peds, parked cars, buses, pursuit, mode switches
npm run shots:damage          # close-up damage screenshots -> tests/tmp/
```

Screenshots and scratch output go to `tests/tmp/` (git-ignored). Headless browsers usually render with software GL, so their frame rates are **not** representative of a real GPU; only the CPU-side timings the tests print are meaningful.



## Controls

| Action | Keyboard | Gamepad |
|---|---|---|
| Throttle | W / ↑ | RT |
| Brake, or reverse when stopped | S / ↓ | LT |
| Steer | A D / ← → | Left stick |
| Handbrake | Space | A |
| Nitro boost (hold, with throttle) | Shift, or hold the BOOST button | X |
| Camera (chase, far, cockpit, hood) | C | Y |
| Look back | B (hold) | B |
| Manual shift (auto gearbox off) | Q / E | LB / RB |
| Recover car | R | Back |
| Pause menu | Esc | Start |
| Telemetry | F3 | |
| Repair a disabled car | Enter (or the REPAIR VEHICLE button) | |

## Architecture

```
src/
  core/Game.js            renderer, fixed 120 Hz physics loop with render interpolation
  core/Input.js           keyboard + gamepad
  physics/PhysicsWorld.js Rapier world, static collider helpers, surface registry
  vehicle/Vehicle.js      the vehicle dynamics controller (see below)
  vehicle/TireModel.js    combined-slip normalized Pacejka tire curve
  vehicle/Drivetrain.js   engine torque curve, clutch, gearbox (auto/manual), engine braking
  vehicle/VehicleConfig.js all tuning values for a car
  vehicle/Cars.js         the five garage cars: physics configs, nitro, sound, paint colours
  vehicle/CarDesigns.js   body designs (shell profiles, lights, wheels, details) for each car
  vehicle/CarVisual.js    builds a car from its design, driven only by the physics state
  vehicle/Nitro.js        nitro tank, regeneration, overheat lockout
  vehicle/Damage.js       crash detection from real momentum change, location-based damage, effects on driving
  vehicle/DamageVisual.js dents/crumples, scuffed paint, broken lights, cracked glass, loose & detached parts, bent wheels
  vehicle/ratings.js      garage ratings, computed from the measured car-stats.json
  fx/ScreenFX.js          speed lines and nitro vignette (2D overlay)
  fx/Particles.js         pooled sparks, dust, glass, paint chunks, engine smoke (2 draw calls)
  fx/Debris.js            detached parts as Rapier rigid bodies
  ui/Garage.js            garage screen: turntable preview, stats, colours, car swap
  camera/CameraRig.js     chase / far chase / cockpit / hood cameras
  world/City.js           procedural city (merged meshes + static colliders)
  world/TrafficLights.js  signal cycle, read by the traffic AI
  traffic/Route.js        lane-level route planner (turns, lane changes, stop lines)
  traffic/TrafficDriver.js AI driver: steering, speed control, signals, yielding, overtaking
  traffic/TrafficSystem.js spawning, density, recycling, lite/full physics switching, police pursuit
  traffic/Pedestrians.js  instanced walkers, crossings, obstacle avoidance, bus passengers
  traffic/TrafficTypes.js, TrafficModels.js  the seven vehicle types and their instanced models
  world/Parking.js        lay-bys cut into sidewalks, parked cars with static colliders
  world/RoadProps.js      speed-limit / yield signs, bus stops and shelters
  traffic/TrafficRenderer.js instanced meshes for all traffic cars
  ui/                     HUD gauge cluster, pause/settings menus, persisted settings
  audio/EngineAudio.js    synthesized engine, tire squeal, wind, rough-surface rumble
tests/physics-test.mjs    vehicle test bench
tests/traffic-test.mjs    traffic simulation: crashes, red-light runs, lane keeping, blocking scenario
tests/damage-test.mjs     crash & damage physics (headless)
tests/damage-smoke.mjs    crash & damage in the browser
tests/traffic-ai-test.mjs, pursuit-test.mjs, transition-test.mjs   traffic AI, police, physics switching
tests/traffic-smoke.mjs   integrated browser test
tests/helpers/world.mjs   shared headless city builder for the tests
```

### Vehicle physics

The car is a single Rapier rigid body with realistic mass (1350 kg), a low center of mass and inertia tensor. Everything else comes from forces applied each 1/120 s step. Nothing is animated.

1. **Suspension.** Each wheel casts three rays (center, front and back of the tire's lower arc). The highest required wheel position wins, so wheels roll smoothly up curbs. Each wheel then gets a spring, a damper (separate bump and rebound rates), anti-roll bars and a bump stop. The resulting load is the tire's normal force, so weight transfer under braking, acceleration and cornering emerges by itself.
2. **Tires.** The model is combined-slip: slip ratio and slip angle are normalized by their peak values, run through one magic-formula curve, and split back into longitudinal and lateral force. A spinning or locked tire loses side grip, which produces power oversteer and handbrake slides. Tires also lose grip slightly under load, and each surface has its own grip (asphalt, concrete, grass, dirt).
3. **Wheel spin.** Each wheel's angular velocity is integrated semi-implicitly against drive torque, brake torque and the tire force (secant linearization, three substeps), which keeps it stable even at zero speed. Engine inertia is reflected through the gear ratio.
4. **Drivetrain.** The engine has a torque curve, rev limiter, engine braking and a slipping launch clutch. RWD uses a limited-slip differential. The gearbox has timed shifts and can be automatic or manual.
5. **Steering.** Steering is rate-limited. Its maximum angle shrinks with speed, derived from the lateral grip available, and it uses Ackermann geometry.
6. **Assists** (all can be toggled): ABS (per-wheel pressure modulation), traction control, and countersteer assist (front wheels follow the rear axle's slip angle during a slide).

Current bench results: 0–100 km/h in 6.3 s, 100–0 km/h in 35.8 m, about 1.08 g peak lateral grip, about 2.8° body roll at 1 g.

### Traffic

Traffic cars are real physics vehicles. They use the same `Vehicle` controller and tire model as the player's car, with sedan (FWD) and van configs and a cheaper single-ray suspension. The AI only operates pedals and a steering angle; it never moves a car directly.

- **Routes**: right-hand traffic with two lanes each way. Cars pick a move at each intersection and change lanes ahead of it: right turns are taken from the outer lane, left turns (map corners only) from the inner lane. Lane changes are cancelled, or wait if the turn needs them, when the target lane is occupied.
- **Driving**: pure-pursuit steering from the rear axle, Intelligent Driver Model speed control, and speed limits based on curvature.
- **Rules**: cars stop for red lights and commit to or stop for yellow lights. They don't enter an intersection they can't clear. At T-junctions they yield to cross traffic.
- **Obstacles**: cars follow the vehicle ahead in their lane corridor, including the player's car. They honk at a player who blocks them. After a few seconds behind a stationary car, they pull around it at a crawl when the next lane is clear.
- **Upkeep**: wrecked, flipped or stuck cars are recycled out of the player's sight. New cars spawn 90–220 m away.
- **Settings**: Pause → Settings → World → Traffic density (off / light 12 / normal 24 / heavy 40).

Collisions with traffic trigger crash sounds through Rapier contact-force events.

### Garage

Five cars, each with its own physics configuration, body, wheels, engine note and paint colours. Choose from the title screen or the pause menu (Garage). Picking a car replaces the player's physics vehicle: the old body is removed, and the new car is placed upright on the ground where you were. If it doesn't fit there, it goes to the start point and nearby traffic is cleared. The chase, cockpit and hood cameras frame each car by its size.

| Car | Drive | Top speed | 0-100 km/h | Grip | 100-0 km/h | Character |
|---|---|---|---|---|---|---|
| Starter Coupe | FWD | 160 km/h | ~8.8 s | 0.92 g | ~38.6 m | balanced, understeers gently |
| Street Racer | RWD | 220 km/h | ~5.4 s | 1.04 g | ~35.1 m | light, revs to 8000, quick steering |
| Muscle Car | RWD | 200 km/h | ~5.2 s | 0.87 g | ~39.0 m | 560 Nm V8, heavy nose, loose rear |
| Supercar | AWD | 290 km/h | ~3.4 s | 1.11 g | ~32.0 m | downforce, carbon brakes |
| Off-Road SUV | AWD | 175 km/h | ~9.4 s | 0.87 g | ~40.1 m | long-travel suspension, all-terrain tires (0.73 g on grass vs ≤0.57 g for the others) |

Top speeds come from each car's gearing plus an electronic limiter. Everything else emerges from torque curves, mass, weight distribution, tires, suspension and brakes. The garage shows the measured numbers from `src/vehicle/car-stats.json`. After changing a car's tuning, run `npm run bench:cars`. `npm run test:cars` fails if the file no longer matches what the cars actually do.

### Nitro

Hold Shift (or the on-screen BOOST button, or X on a gamepad) with the throttle on. Nitro multiplies engine torque (×1.45–1.65 depending on the car), and that extra torque goes through the gearbox and tires like any other. While boosting, the car's limiter is raised by 8%, so the extra speed is earned, not added. A full tank lasts 3.6–5 s depending on the car. It refills over ~15 s, starting 1.2 s after you let go. Running it completely empty overheats the system: no recharge for 2.5 s, and no boost until the tank is back to 25%. Effects: exhaust flames, speed lines, a wider camera FOV, a light edge vignette, and whoosh, hiss and blow-off sounds.

### Crashes & damage

**Detection (real physics, no scripted crashes).** The car's own forces (suspension, tires, drag) are applied as impulses before each physics step, so the velocity the body should have afterwards is known. The difference after Rapier's step is the contact impulse from whatever was hit, divided by the car's mass. That is the real momentum transfer. Hitting the same car, a heavy SUV feels a smaller velocity change, takes less damage and shoves the other car harder. The change is summed over an 83 ms window:
- Below 1.6 m/s nothing happens.
- Up to 3 m/s (about a 10 km/h tap) you only hear it.
- Above that, damage grows with the velocity change to the power 1.35.

Damage is dealt only when an impact's peak grows, so pushing or scraping along a wall can't keep re-damaging the car. Rapier's contact manifold gives the contact point and normal. That decides where the damage lands and what was hit: wall, pole, vehicle or ground. Each car has a toughness, and the supercar's engine is in the middle, so nose hits spare it.

**What damage does to the driving.**

| Part | Effect |
|---|---|
| Engine | Less torque and top speed, random misfires (the sound stumbles and pops), then failure. |
| Wheels near the hit | Bent toe, so the car pulls to one side. A bent rim wobbles: a real vertical force once per revolution, so the body shakes and the camera judders. |
| Suspension | A softer spring, weaker dampers and a sagging corner. |
| Front suspension | Slower, smaller steering response. |
| Tires | Less grip. A flat tire (under 20%) has a smaller rolling radius, much less grip and lots of drag. |
| Body | More aerodynamic drag. |

Condition levels: Good ≥ 75%, Moderate ≥ 50%, Severe ≥ 25%, Critical below that. At 0% engine, or under 20% overall, the car is disabled:
- No drive.
- The engine winds down.
- It stays a normal physics body that rolls and can be pushed.
- A VEHICLE DISABLED banner offers REPAIR VEHICLE.

**What you see.** Every body mesh is subdivided and dented at the real impact points, with crumple noise. Dents build up in place, and the hood buckles. You also get:
- Scuffed paint.
- Dead headlights and taillights per side.
- A cracked windshield, also visible from the cockpit.
- Mirrors and bumpers that hang loose, then fly off as rigid-body debris.
- Cambered, wobbling wheels and squashed flat tires.

Impacts give sparks, dust, glass and paint chunks, a crunch and metal-ring sound scaled to severity, glass tinkle, camera shake in every view, and gamepad rumble. A damaged engine smokes: white steam first, then black. Traffic cars take damage the same way, without the contact query. Wrecked ones are recycled out of sight.

**Repairs** are in three places: the failure banner (or Enter), the pause menu (Repair vehicle, which shows the current %), and the garage (each car's condition and a Repair button). Damage is kept per car for the session. Swap cars and come back, and the dents are still there.

## Traffic AI

- **Seven vehicle types** (sedan, SUV, pickup, sports car, delivery van, bus, police) with their own mass, size, acceleration, braking and top speed; real physics bodies, instanced low-poly models, brake lights, turn signals, hazards and police light bars.
- **Driver personalities** (cautious / normal / aggressive) scale following distance, speed, braking, lane-change and yellow-light behaviour.
- **Intersections**: signals with red / yellow / green, stop lines, right turns, left turns that yield to oncoming traffic, yield signs on the outer ring. Cars stop at red, clear the junction and never block it.
- **Reactions**: IDM car-following, collision-course braking against the player, honking when blocked, overtaking parked players and wrecks, shock braking after a crash, damaged cars slow down, wrecks are towed once out of sight.
- **Pedestrians**: 70 instanced walkers on the sidewalks. They wait at the kerb and cross only on a long enough red (or a gap at unsignalised crossings); cars stop for them. A car that mounts the pavement scatters them. A player hit knocks the walker down (impact, shake, small slowdown); they get up elsewhere.
- **Pedestrian collision**: walkers are not Rapier bodies (70 more bodies would cost more than they are worth). Every static solid (shelters, poles, signs, buildings) is registered in `PhysicsWorld.obstacles` and walkers near the player are pushed out of them with circle-vs-box tests and steer around them at the kerb. Test: all 18 shelters, 0 frames inside a solid.
- **Parked cars and lay-bys**: 64 lay-bys are cut into the sidewalk slabs (two per eligible block) holding 95 parked cars, each aligned with its bay, with a static collision box. Traffic stays in its lanes so it never touches them; ramming one stops the player.
- **Road markings**: stop lines, zebra crossings, lane arrows (left+straight in the inner lane, right+straight in the outer lane, plus turn-only arrows 27 m back), yield "shark teeth" on side streets and bay lines. All are flat geometry with a polygon offset, so they do not flicker.
- **Buses**: 18 stops (sign, shelter, yellow bay bars). A bus whose route passes a stop moves to the outer lane, slows, stops with hazards on for 6-11 s, then signals and rejoins. Passengers walk to the door and board; arriving buses let some out. Buses stop in the lane, not in a lay-by, and not when turning left before the stop.
- **Police pursuit**: a red light or speeding near a cruiser starts a pursuit. Up to four cruisers within 140 m join, plan a route toward the player through the grid (greedy junction choice, periodic re-plans), brake for corners and cars, and rubber-band so they stay close. HUD shows units, escape and busted meters. Stop next to a cruiser for 3 s to be BUSTED; get more than 90-160 m away for long enough to ESCAPE. No roadblocks, no ramming.
- **Simplified <-> full physics**: cars more than 200 m away switch to a physics-free "lite" mode (and back under 150 m). The switch keeps position, heading, speed and suspension: measured pops are under 1 cm, 0.6 degrees and 0.03 m/s (`npm run test:transition`).
- **Props**: 50 km/h speed-limit signs, yield signs, bus stops with shelters.

Tests: `npm run test:traffic` (30-car soak), `test:traffic-ai` (wrecks, ramming, pedestrians, parked cars, bus stops, passengers, cost), `test:pursuit` (chase / busted / escape), `test:transition` (lite <-> full), `test:traffic-browser` (everything together in the real page; needs `npm run dev`).

### Performance numbers

Headless Chromium in this project's test environment draws with SwiftShader (software GL), so its frame rate (about 10-17 fps with 45 cars) says nothing about a real GPU. The tests label it as software. Only the JavaScript costs are meaningful: with 45 cars and 70 pedestrians, about 3.3 ms per frame for the traffic AI and instances plus pedestrians, and about 2.3 ms each for the traffic vehicle step and the Rapier step (headless Node and software-GL browser runs). **No test has been run on real GPU hardware.**

# Camera runtime

Shared chase-camera implementation used by City flight and driving. It accepts
vehicle-neutral target state and injected clearance/terrain queries; it owns no
City document, game state, input lease or camera lease. The host remains
responsible for acquiring and releasing the camera and for supplying queries.
The `./clearance` export provides the bounded camera sweep and conjunction
policy over the public Game SDK collision index; both Flight and Driving use it.

`VehicleChaseCamera` and its types previously lived in `miami-driving`; that
package retains a re-export for existing consumers. The implementation is
unchanged in this extraction. This private source package uses the same Three.js
version range as the City UI and the existing Game SDK surface query contract.
It is not yet a versioned public distribution or a sandbox capability.

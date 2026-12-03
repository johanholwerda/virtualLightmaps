# Sponza

`sponza.glb`: the Crytek Sponza (Frank Meinl, after the original by Marko Dabrovic) with the 1024x1024 PBR textures of
Alexandre Pestana, as `sponza-png.glb` of [Ludicon/sponza-gltf](https://github.com/Ludicon/sponza-gltf): the
[Khronos glTF Sponza](https://github.com/KhronosGroup/glTF-Sample-Assets/blob/main/Models/Sponza/README.md) (MikkTSpace
tangents) with the uncompressed PNG textures of [Hans-Kristian Arntzen](https://themaister.net/sponza-gltf-pbr/), see
[An Updated Sponza glTF](https://www.ludicon.com/castano/blog/2026/02/an-updated-sponza-gltf/).

Stripped to what the app reads, the geometry and the normal maps (37.5 MB instead of 118 MB):

    node tools/sponza/stripGlb.mjs sponza-png.glb src/irradianceCache/data/sponza/sponza.glb

The base color, metallic roughness and occlusion textures are left out: get them from `sponza-png.glb` when the app
uses them.

It replaces a three.js re-export of the same model (`data/sponza-palace`), whose normal maps were 512x512 with red and
green mixed (correlated by 0.5 to 0.99): they showed seams where the UVs are mirrored, at the tops of the arches.

## License

&copy; 2016, Crytek, [CRYENGINE Limited License Agreement](https://github.com/KhronosGroup/glTF-Sample-Assets/blob/main/LICENSES/LicenseRef-CRYENGINE-Agreement.txt).
See the licensing notes of the Khronos README for the history of the model and its textures (Morgan McGuire, Alexandre
Pestana).

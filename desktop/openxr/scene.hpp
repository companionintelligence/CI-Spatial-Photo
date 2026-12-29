#pragma once

// A bounded point preview of server/app/plywriter.py's binary Photo export.
// No third-party file loader, XR runtime or headset is needed for these tests.
#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <istream>
#include <stdexcept>
#include <string>
#include <vector>

namespace photo {
struct Vec {
    float x, y, z;
    Vec operator+(Vec b) const { return {x + b.x, y + b.y, z + b.z}; }
    Vec operator-(Vec b) const { return {x - b.x, y - b.y, z - b.z}; }
    Vec operator*(float k) const { return {x * k, y * k, z * k}; }
    Vec cross(Vec b) const { return {y*b.z - z*b.y, z*b.x - x*b.z, x*b.y - y*b.x}; }
};

struct Rotation {
    Vec v;
    float w;
    Vec rotate(Vec p) const {
        const Vec t = v.cross(p) * 2;
        return p + t*w + v.cross(t);
    }
    Rotation inverse() const { return {v * -1, w}; }
};

struct Pose { Rotation orientation; Vec position; };
struct Frustum { float left, right, down, up; }; // Tangents, not angles
struct Point { Vec position; uint32_t rgba; float radius; };
using Scene = std::vector<Point>;
constexpr int side = 512;
constexpr uint32_t background = 0xff20150f;
inline constexpr const char* fields[] = {
    "x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
    "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"
};

inline Scene readScene(std::istream& input) {
    auto line = [&] {
        char data[128];
        if (!input.getline(data, sizeof data)) throw std::runtime_error("Bad Photo PLY header");
        std::string s(data, static_cast<size_t>(input.gcount()) - 1);
        if (!s.empty() && s.back() == '\r') s.pop_back();
        return s;
    };
    if (line() != "ply" || line() != "format binary_little_endian 1.0")
        throw std::runtime_error("Expected a binary little-endian Photo PLY");
    const std::string prefix = "element vertex ";
    const auto vertex = line();
    if (vertex.find(prefix) != 0) throw std::runtime_error("Missing vertices");
    unsigned count = 0;
    const auto end = vertex.data() + vertex.size();
    const auto n = std::from_chars(vertex.data() + prefix.size(), end, count);
    if (n.ec != std::errc{} || n.ptr != end || !count || count > 1000000)
        throw std::runtime_error("Expected 1 to 1000000 points");
    for (auto field : fields)
        if (line() != std::string("property float ") + field)
            throw std::runtime_error("Expected Photo's 17-field Gaussian export");
    if (line() != "end_header") throw std::runtime_error("Extra PLY fields");

    auto color = [](float dc) {
        return static_cast<uint32_t>(std::clamp(0.5f + 0.28209479f*dc, 0.f, 1.f) * 255 + 0.5f);
    };
    Scene points;
    points.reserve(count);
    for (unsigned i = 0; i < count; ++i) {
        float a[17];
        if (!input.read(reinterpret_cast<char*>(a), sizeof a))
            throw std::runtime_error("Truncated Photo PLY");
        for (float f : a)
            if (!std::isfinite(f)) throw std::runtime_error("Non-finite point data");
        if (a[9] < -5) continue;
        const auto rgba = color(a[6]) | color(a[7]) << 8 | color(a[8]) << 16 | 0xff000000u;
        points.push_back({{a[0], a[1], a[2]}, rgba, std::exp(std::min(a[10], 0.f))});
    }
    if (points.empty()) throw std::runtime_error("No visible Photo points");
    return points;
}

// Anchor the photo once on session entry. Use both the eye pose and its
// asymmetric frustum for each subsequent frame. OpenGL rows start at bottom.
using Pixels = std::vector<uint32_t>;
inline Pixels render(const Scene& points, const Pose& anchor, const Pose& eye, Frustum f) {
    if (!(f.left < f.right && f.down < f.up)) throw std::runtime_error("Invalid eye frustum");
    const float fx = side / (f.right - f.left), fy = side / (f.up - f.down);
    Pixels pixels(side*side, background);
    std::vector<float> depth(side*side, 100.f);
    for (const auto& point : points) {
        const Vec p = eye.orientation.inverse().rotate(
            anchor.orientation.rotate(point.position) + (anchor.position - eye.position));
        const float z = -p.z;
        if (!(z > .05f && z < 100.f)) continue;
        const float x = (p.x/z - f.left)*fx, y = (p.y/z - f.down)*fy;
        if (!(x >= 0 && x < side && y >= 0 && y < side)) continue;
        const int r = static_cast<int>(std::clamp(point.radius*fx/z, 1.f, 4.f));
        for (int j = std::max(0, int(y)-r); j <= std::min(side-1, int(y)+r); ++j) {
            for (int i = std::max(0, int(x)-r); i <= std::min(side-1, int(x)+r); ++i) {
                const int at = j*side+i;
                if (z < depth[at]) {
                    depth[at] = z;
                    pixels[at] = point.rgba;
                }
            }
        }
    }
    return pixels;
}
} // namespace photo

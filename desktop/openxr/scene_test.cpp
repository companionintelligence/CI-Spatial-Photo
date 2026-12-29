#include "scene.hpp"
#include <iostream>
#include <limits>
#include <sstream>

namespace {
using namespace photo;

void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

std::string fixture(float z) {
    std::ostringstream data;
    data << "ply\r\nformat binary_little_endian 1.0\r\nelement vertex 1\r\n";
    for (auto name : fields) data << "property float " << name << "\r\n";
    data << "end_header\r\n";
    float row[17] = {0, 0, z, 0, 0, 0, 1.8f, 0, -1.8f, 2, -6, -6, -6, 1, 0, 0, 0};
    data.write(reinterpret_cast<const char*>(row), sizeof row);
    return data.str();
}

void reject(const std::string& data) {
    std::istringstream input(data);
    try { readScene(input); }
    catch (const std::runtime_error&) { return; }
    throw std::runtime_error("Malformed PLY accepted");
}

void test() {
    auto valid = fixture(0);
    std::istringstream input(valid);
    auto scene = readScene(input);
    require(scene.size() == 1 && scene[0].rgba == 0xff0080ffu, "Expected orange DC color");
    reject("");
    reject(valid.substr(0, valid.size()-1));
    reject(fixture(std::numeric_limits<float>::infinity()));
    reject(fixture(std::numeric_limits<float>::quiet_NaN()));
    for (const char* count : {"0", "1000001", "-1", "1x"}) {
        auto bad = valid;
        reject(bad.replace(bad.find("vertex 1")+7, 1, count));
    }
    auto bad = valid;
    reject(bad.replace(bad.find("f_dc_0"), 6, "bad"));
    const Pose anchor{{{0, 0, 0}, 1}, {0, 0, -2}};
    const Pose left{anchor.orientation, {-.03125f, 0, 0}};
    const Pose right{anchor.orientation, {.03125f, 0, 0}};
    const Frustum f{-1, 1, -1, 1};
    const int center = (side/2)*side + side/2;
    // A far blue point should stay behind the orange one. Skip points behind the head.
    scene.push_back({{0, 0, -1}, 0xffff0000u, .001f});
    scene.push_back({{0, 0, 3}, 0xff00ff00u, .001f});
    const auto l = render(scene, anchor, left, f);
    const auto r = render(scene, anchor, right, f);
    require(l[center+4] == scene[0].rgba && r[center-4] == scene[0].rgba, "Wrong stereo disparity");
    require(l[center-4] == background && r[center+4] == background, "Swapped eyes");
    require(render(scene, anchor, left, {-.5f, 1.5f, -1, 1})[center-124] == scene[0].rgba, "Off-axis FOV");
    Pose turned = left;
    turned.orientation = {{0, 1, 0}, 0};
    scene.resize(1);
    const auto away = render(scene, anchor, turned, f);
    require(std::all_of(away.begin(), away.end(), [](auto p){ return p == background; }), "Head turn");
}
} // namespace

int main() {
    try {
        test();
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << std::endl;
        return 1;
    }
}

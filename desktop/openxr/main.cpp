// Windows-only OpenXR Simulator smoke test for Photo exports. Never linked into Tauri.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define XR_USE_PLATFORM_WIN32
#define XR_USE_GRAPHICS_API_OPENGL
#include <windows.h>
#include <unknwn.h>
#include <GL/gl.h>
#include <openxr/openxr.h>
#include <openxr/openxr_platform.h>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include "scene.hpp"

namespace {
using namespace photo;
using Clock = std::chrono::steady_clock;
constexpr auto stereo = XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO;
constexpr int64_t rgba8 = 0x8058; // GL_RGBA8

void check(XrResult result, const char* call) {
    if (result != XR_SUCCESS)
        throw std::runtime_error(std::string(call) + " returned " + std::to_string(result));
}
#define XR(call) check((call), #call)

struct Context {
    HWND window = nullptr;
    HDC dc = nullptr;
    HGLRC gl = nullptr;
    XrInstance instance = XR_NULL_HANDLE;
    XrSession session = XR_NULL_HANDLE;
    XrSpace space = XR_NULL_HANDLE;
    XrSwapchain chains[2]{};
    std::vector<XrSwapchainImageOpenGLKHR> images[2];

    ~Context() {
        for (auto chain : chains) if (chain) xrDestroySwapchain(chain);
        if (space) xrDestroySpace(space);
        if (session) xrDestroySession(session);
        if (instance) xrDestroyInstance(instance);
        if (gl) {
            wglMakeCurrent(nullptr, nullptr);
            wglDeleteContext(gl);
        }
        if (dc) ReleaseDC(window, dc);
        if (window) DestroyWindow(window);
    }

    void createGL(XrSystemId id) {
        PFN_xrGetOpenGLGraphicsRequirementsKHR requirements = nullptr;
        XR(xrGetInstanceProcAddr(instance, "xrGetOpenGLGraphicsRequirementsKHR",
                                 reinterpret_cast<PFN_xrVoidFunction*>(&requirements)));
        XrGraphicsRequirementsOpenGLKHR limits{XR_TYPE_GRAPHICS_REQUIREMENTS_OPENGL_KHR};
        XR(requirements(instance, id, &limits));
        WNDCLASSW wc{};
        wc.hInstance = GetModuleHandleW(nullptr);
        wc.lpszClassName = L"PhotoOpenXRTest";
        wc.style = CS_OWNDC;
        wc.lpfnWndProc = DefWindowProcW;
        if (!RegisterClassW(&wc)) throw std::runtime_error("Cannot register WGL window");
        window = CreateWindowW(wc.lpszClassName, L"Photo test", WS_POPUP, 0, 0, 64, 64,
                               nullptr, nullptr, wc.hInstance, nullptr);
        if (!window || !(dc = GetDC(window))) throw std::runtime_error("Cannot create WGL window");
        PIXELFORMATDESCRIPTOR pfd{};
        pfd.nSize = sizeof(pfd);
        pfd.nVersion = 1;
        pfd.dwFlags = PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER;
        pfd.iPixelType = PFD_TYPE_RGBA;
        pfd.cColorBits = 32;
        const int format = ChoosePixelFormat(dc, &pfd);
        if (!format || !SetPixelFormat(dc, format, &pfd) ||
            !(gl = wglCreateContext(dc)) || !wglMakeCurrent(dc, gl))
            throw std::runtime_error("Unable to create OpenGL context");
        GLint major = 0, minor = 0;
        glGetIntegerv(0x821B, &major); // GL_MAJOR_VERSION
        glGetIntegerv(0x821C, &minor); // GL_MINOR_VERSION
        std::cout << "OpenGL " << major << '.' << minor << std::endl;
        if (glGetError() || XR_MAKE_VERSION(major, minor, 0) < limits.minApiVersionSupported)
            throw std::runtime_error("Driver does not meet simulator OpenGL requirements");
    }

    void open() {
        const char* extension = XR_KHR_OPENGL_ENABLE_EXTENSION_NAME;
        XrInstanceCreateInfo create{XR_TYPE_INSTANCE_CREATE_INFO};
        create.applicationInfo = {"Photo stereo test", 1, "Photo", 1, XR_MAKE_VERSION(1, 0, 0)};
        create.enabledExtensionCount = 1;
        create.enabledExtensionNames = &extension;
        XR(xrCreateInstance(&create, &instance));
        XrInstanceProperties runtime{XR_TYPE_INSTANCE_PROPERTIES};
        XR(xrGetInstanceProperties(instance, &runtime));
        std::cout << "Runtime " << runtime.runtimeName << std::endl;
        if (std::string(runtime.runtimeName) != "OpenXR Simulator Runtime")
            throw std::runtime_error("Expected OpenXR Simulator. Check XR_RUNTIME_JSON and run as a normal user.");
        XrSystemGetInfo head{XR_TYPE_SYSTEM_GET_INFO};
        head.formFactor = XR_FORM_FACTOR_HEAD_MOUNTED_DISPLAY;
        XrSystemId id{};
        XR(xrGetSystem(instance, &head, &id));
        uint32_t count = 0;
        XR(xrEnumerateViewConfigurationViews(instance, id, stereo, 0, &count, nullptr));
        if (count != 2) throw std::runtime_error("Expected two stereo views");
        createGL(id);
        XrGraphicsBindingOpenGLWin32KHR binding{XR_TYPE_GRAPHICS_BINDING_OPENGL_WIN32_KHR};
        binding.hDC = dc;
        binding.hGLRC = gl;
        XrSessionCreateInfo start{XR_TYPE_SESSION_CREATE_INFO};
        start.next = &binding;
        start.systemId = id;
        XR(xrCreateSession(instance, &start, &session));
        XrReferenceSpaceCreateInfo ref{XR_TYPE_REFERENCE_SPACE_CREATE_INFO};
        ref.referenceSpaceType = XR_REFERENCE_SPACE_TYPE_LOCAL;
        ref.poseInReferenceSpace.orientation.w = 1;
        XR(xrCreateReferenceSpace(session, &ref, &space));
        XR(xrEnumerateSwapchainFormats(session, 0, &count, nullptr));
        std::vector<int64_t> formats(count);
        XR(xrEnumerateSwapchainFormats(session, count, &count, formats.data()));
        if (std::find(formats.begin(), formats.end(), rgba8) == formats.end())
            throw std::runtime_error("Missing GL_RGBA8 swapchain format");
        XrSwapchainCreateInfo swap{XR_TYPE_SWAPCHAIN_CREATE_INFO};
        swap.usageFlags = XR_SWAPCHAIN_USAGE_COLOR_ATTACHMENT_BIT |
                          XR_SWAPCHAIN_USAGE_TRANSFER_DST_BIT | XR_SWAPCHAIN_USAGE_TRANSFER_SRC_BIT;
        swap.format = rgba8;
        swap.width = swap.height = side;
        swap.sampleCount = swap.faceCount = swap.arraySize = swap.mipCount = 1;
        for (int i = 0; i < 2; ++i) {
            XR(xrCreateSwapchain(session, &swap, &chains[i]));
            XR(xrEnumerateSwapchainImages(chains[i], 0, &count, nullptr));
            images[i].resize(count, {XR_TYPE_SWAPCHAIN_IMAGE_OPENGL_KHR});
            XR(xrEnumerateSwapchainImages(chains[i], count, &count,
                reinterpret_cast<XrSwapchainImageBaseHeader*>(images[i].data())));
        }
    }

    void upload(int eye, const Pixels& pixels, bool verify) {
        uint32_t index = 0;
        XrSwapchainImageAcquireInfo acquire{XR_TYPE_SWAPCHAIN_IMAGE_ACQUIRE_INFO};
        XR(xrAcquireSwapchainImage(chains[eye], &acquire, &index));
        XrSwapchainImageWaitInfo wait{XR_TYPE_SWAPCHAIN_IMAGE_WAIT_INFO};
        wait.timeout = 2'000'000'000;
        XR(xrWaitSwapchainImage(chains[eye], &wait));
        glBindTexture(GL_TEXTURE_2D, images[eye].at(index).image);
        glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, side, side, GL_RGBA, GL_UNSIGNED_BYTE, pixels.data());
        if (verify) {
            Pixels actual(pixels.size());
            glGetTexImage(GL_TEXTURE_2D, 0, GL_RGBA, GL_UNSIGNED_BYTE, actual.data());
            if (actual != pixels) throw std::runtime_error("Eye texture readback mismatch");
        }
        glBindTexture(GL_TEXTURE_2D, 0);
        glFlush();
        if (glGetError()) throw std::runtime_error("OpenGL eye upload failed");
        XrSwapchainImageReleaseInfo release{XR_TYPE_SWAPCHAIN_IMAGE_RELEASE_INFO};
        XR(xrReleaseSwapchainImage(chains[eye], &release));
    }
};

Pose pose(XrPosef p) {
    const auto q = p.orientation;
    return {{{q.x, q.y, q.z}, q.w}, {p.position.x, p.position.y, p.position.z}};
}

bool frame(Context& xr, const Scene& scene, Pose& anchor, float distance, bool first) {
    XrFrameState state{XR_TYPE_FRAME_STATE};
    XrFrameWaitInfo wait{XR_TYPE_FRAME_WAIT_INFO};
    XR(xrWaitFrame(xr.session, &wait, &state));
    XrFrameBeginInfo begin{XR_TYPE_FRAME_BEGIN_INFO};
    XR(xrBeginFrame(xr.session, &begin));
    XrFrameEndInfo end{XR_TYPE_FRAME_END_INFO};
    end.displayTime = state.predictedDisplayTime;
    end.environmentBlendMode = XR_ENVIRONMENT_BLEND_MODE_OPAQUE;
    XrCompositionLayerProjection layer{XR_TYPE_COMPOSITION_LAYER_PROJECTION};
    const auto* header = reinterpret_cast<const XrCompositionLayerBaseHeader*>(&layer);
    XrCompositionLayerProjectionView projections[2]{};
    if (state.shouldRender) {
        XrViewLocateInfo locate{XR_TYPE_VIEW_LOCATE_INFO};
        locate.viewConfigurationType = stereo;
        locate.displayTime = end.displayTime;
        locate.space = xr.space;
        XrViewState tracking{XR_TYPE_VIEW_STATE};
        XrView views[2]{{XR_TYPE_VIEW}, {XR_TYPE_VIEW}};
        uint32_t count = 0;
        XR(xrLocateViews(xr.session, &locate, &tracking, 2, &count, views));
        constexpr auto valid = XR_VIEW_STATE_ORIENTATION_VALID_BIT | XR_VIEW_STATE_POSITION_VALID_BIT;
        if (count == 2 && (tracking.viewStateFlags & valid) == valid) {
            if (first) {
                const auto left = pose(views[0].pose), right = pose(views[1].pose);
                anchor.orientation = left.orientation;
                anchor.position = (left.position + right.position)*.5f +
                                  anchor.orientation.rotate({0, 0, -distance});
            }
            Pixels leftEye;
            for (int i = 0; i < 2; ++i) {
                const auto& f = views[i].fov;
                auto pixels = render(scene, anchor, pose(views[i].pose),
                    {std::tan(f.angleLeft), std::tan(f.angleRight), std::tan(f.angleDown), std::tan(f.angleUp)});
                xr.upload(i, pixels, first);
                if (first) {
                    if (std::all_of(pixels.begin(), pixels.end(), [](auto p){ return p == background; }))
                        throw std::runtime_error("Empty projection. Check scene distance.");
                    if (i == 0) leftEye = std::move(pixels);
                    else if (pixels == leftEye) throw std::runtime_error("Identical stereo projections");
                }
                auto& view = projections[i];
                view.type = XR_TYPE_COMPOSITION_LAYER_PROJECTION_VIEW;
                view.pose = views[i].pose;
                view.fov = f;
                view.subImage.swapchain = xr.chains[i];
                view.subImage.imageRect.extent = {side, side};
            }
            layer.space = xr.space;
            layer.viewCount = 2;
            layer.views = projections;
            end.layers = &header;
            end.layerCount = 1;
        }
    }
    XR(xrEndFrame(xr.session, &end));
    return end.layerCount == 1;
}

void test(const Scene& scene, int target, float distance) {
    Context xr;
    xr.open();
    Pose anchor{};
    bool running = false, exiting = false;
    int submitted = 0;
    auto deadline = Clock::now() + std::chrono::seconds(15);
    while (Clock::now() < deadline) {
        MSG message;
        while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        XrEventDataBuffer event{XR_TYPE_EVENT_DATA_BUFFER};
        const auto result = xrPollEvent(xr.instance, &event);
        if (result == XR_SUCCESS) {
            if (event.type == XR_TYPE_EVENT_DATA_INSTANCE_LOSS_PENDING)
                throw std::runtime_error("Lost simulator instance");
            if (event.type != XR_TYPE_EVENT_DATA_SESSION_STATE_CHANGED) continue;
            const auto next = reinterpret_cast<const XrEventDataSessionStateChanged*>(&event)->state;
            if (next == XR_SESSION_STATE_READY) {
                XrSessionBeginInfo begin{XR_TYPE_SESSION_BEGIN_INFO};
                begin.primaryViewConfigurationType = stereo;
                XR(xrBeginSession(xr.session, &begin));
                running = true;
            } else if (next == XR_SESSION_STATE_STOPPING) {
                XR(xrEndSession(xr.session));
                if (submitted < target) throw std::runtime_error("Session stopped early");
                std::cout << "Submitted " << submitted << " stereo frames" << std::endl;
                return;
            } else if (next == XR_SESSION_STATE_EXITING || next == XR_SESSION_STATE_LOSS_PENDING) {
                throw std::runtime_error("Simulator exited unexpectedly");
            }
            continue;
        }
        check(result == XR_EVENT_UNAVAILABLE ? XR_SUCCESS : result, "xrPollEvent");
        if (!running || exiting) { Sleep(5); continue; }
        if (frame(xr, scene, anchor, distance, submitted == 0)) {
            ++submitted;
            deadline = Clock::now() + std::chrono::seconds(15);
            if (submitted == target) {
                XR(xrRequestExitSession(xr.session));
                exiting = true;
            }
        }
    }
    throw std::runtime_error("Timed out waiting for a session event or valid stereo views");
}
} // namespace

int wmain(int argc, wchar_t** argv) {
    try {
        if (argc != 4) throw std::runtime_error("Expected a Photo PLY path, frame count and camera distance");
        const auto frames = std::stoi(argv[2]);
        const auto distance = std::stof(argv[3]);
        if (frames < 1 || frames > 3600 || !(distance > .05f && distance < 100))
            throw std::runtime_error("Frame count or camera distance out of range");
        std::ifstream input(std::filesystem::path(argv[1]), std::ios::binary);
        if (!input) throw std::runtime_error("Cannot open Photo PLY");
        const auto scene = photo::readScene(input);
        test(scene, frames, distance);
        std::cout << "PASS " << scene.size() << " points, distinct eye textures verified, session closed" << std::endl;
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL " << e.what() << std::endl;
        return 1;
    }
}

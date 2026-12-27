cmake_minimum_required(VERSION 3.20)
project(PhotoOpenXRTest LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

enable_testing()
add_executable(photo-scene-test scene_test.cpp)
add_test(NAME photo-scene COMMAND photo-scene-test)

if(WIN32)
    if(NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
        message(FATAL_ERROR "Use the x64 build of the simulator and loader")
    endif()
    set(OPENXR_SDK "" CACHE PATH "Extracted Khronos openxr_loader_windows archive")
    find_package(OpenXR CONFIG REQUIRED PATHS "${OPENXR_SDK}/x64/lib/cmake/openxr" NO_DEFAULT_PATH)
    add_executable(photo-xr main.cpp)
    target_link_libraries(photo-xr PRIVATE OpenXR::openxr_loader opengl32 gdi32 user32)
    if(MINGW)
        target_link_options(photo-xr PRIVATE -municode -static -static-libgcc -static-libstdc++)
    endif()
    add_custom_command(TARGET photo-xr POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
        "$<TARGET_FILE:OpenXR::openxr_loader>" "$<TARGET_FILE_DIR:photo-xr>"
        VERBATIM)
endif()

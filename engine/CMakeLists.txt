# The Groovekeeper engine: a separate process that owns the project, plays it, hosts plugins and renders.
# M2: a probe. It proves that Tracktion Engine builds and runs on Windows, macOS and Linux.
cmake_minimum_required(VERSION 3.22)

# JUCE and Tracktion Engine are built into the program, so the runtime is too
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0" CACHE STRING "")

project(GroovekeeperEngine VERSION 0.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set_property(GLOBAL PROPERTY USE_FOLDERS YES)

option(GK_BUILD_TESTS "Build the engine's tests" ON)

# Tracktion Engine v3.2.0 and the JUCE it pins (8.0.6), as git submodules. Only their modules: no examples.
set(TE external/tracktion_engine)
if(NOT EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/${TE}/modules/juce/CMakeLists.txt")
    message(FATAL_ERROR "The submodules are missing. Run: git submodule update --init --recursive")
endif()
file(READ "${TE}/VERSION.md" GK_TRACKTION_VERSION)
string(STRIP "${GK_TRACKTION_VERSION}" GK_TRACKTION_VERSION)
add_subdirectory(${TE}/modules/juce EXCLUDE_FROM_ALL)
add_subdirectory(${TE}/modules EXCLUDE_FROM_ALL)

# --- the engine as a library: everything but main(), so the tests link the same code ---------------------------
# Its headers use only the standard library. JUCE and Tracktion Engine stay inside.
add_library(gk_engine STATIC
    src/host.cpp
    src/host.h)
target_include_directories(gk_engine PUBLIC src)
target_compile_definitions(gk_engine PRIVATE
    GK_TRACKTION_VERSION="${GK_TRACKTION_VERSION}"
    JUCE_PLUGINHOST_VST3=1
    JUCE_USE_CURL=0
    JUCE_WEB_BROWSER=0
    JUCE_ASIO=0
    JUCE_STRICT_REFCOUNTEDPOINTER=1
    JUCE_MODAL_LOOPS_PERMITTED=1
    TRACKTION_LOG_DEVICES=0
    # No time stretch yet: which library to use is M3's choice. Elastique is proprietary and stays off.
    TRACKTION_ENABLE_TIMESTRETCH_SOUNDTOUCH=0
    TRACKTION_ENABLE_TIMESTRETCH_RUBBERBAND=0
    TRACKTION_ENABLE_TIMESTRETCH_ELASTIQUE=0)
target_link_libraries(gk_engine PRIVATE
    tracktion::tracktion_core
    tracktion::tracktion_engine
    tracktion::tracktion_graph
    juce::juce_audio_devices
    juce::juce_audio_processors
    juce::juce_audio_utils
    juce::juce_recommended_config_flags)
if(MSVC)
    target_compile_options(gk_engine PRIVATE /W4 /bigobj)
else()
    target_compile_options(gk_engine PRIVATE -Wall -Wextra -Wno-unknown-pragmas)
endif()
if(APPLE)
    target_compile_options(gk_engine PRIVATE -fno-aligned-allocation)
endif()
if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_link_libraries(gk_engine PRIVATE atomic)
endif()

# --- the program -----------------------------------------------------------------------------------------------
add_executable(groovekeeper-engine src/main.cpp)
target_link_libraries(groovekeeper-engine PRIVATE gk_engine)

# --- tests -----------------------------------------------------------------------------------------------------
if(GK_BUILD_TESTS)
    include(FetchContent)
    FetchContent_Declare(Catch2
        GIT_REPOSITORY https://github.com/catchorg/Catch2.git
        GIT_TAG v3.16.1
        GIT_SHALLOW TRUE)
    FetchContent_MakeAvailable(Catch2)

    add_executable(gk_engine_tests tests/render_test.cpp)
    target_link_libraries(gk_engine_tests PRIVATE gk_engine Catch2::Catch2WithMain)

    enable_testing()
    add_test(NAME engine COMMAND gk_engine_tests)
endif()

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

# Fixes to the pinned JUCE and Tracktion Engine that the engine can't do without, as patch files in engine/patches:
# juce-*.patch and tracktion-*.patch. Each says in THIRD_PARTY.md what it is and where it comes from. Applied once: a
# patch that is already in is left alone.
find_package(Git REQUIRED)
function(gk_apply_patches pattern folder what)
    file(GLOB patches "${CMAKE_CURRENT_SOURCE_DIR}/patches/${pattern}")
    foreach(patch IN LISTS patches)
        execute_process(COMMAND "${GIT_EXECUTABLE}" apply --reverse --check --ignore-whitespace "${patch}"
            WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/${folder}" RESULT_VARIABLE not_applied OUTPUT_QUIET ERROR_QUIET)
        if(not_applied)
            execute_process(COMMAND "${GIT_EXECUTABLE}" apply --ignore-whitespace "${patch}"
                WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/${folder}" RESULT_VARIABLE failed)
            if(failed)
                message(FATAL_ERROR "The patch ${patch} does not apply to the ${what} in ${folder}. Is that the pinned one, without other changes?")
            endif()
            message(STATUS "Applied ${patch}")
        endif()
    endforeach()
endfunction()
gk_apply_patches("juce-*.patch" "${TE}/modules/juce" "JUCE")
gk_apply_patches("tracktion-*.patch" "${TE}" "Tracktion Engine")

add_subdirectory(${TE}/modules/juce EXCLUDE_FROM_ALL)
add_subdirectory(${TE}/modules EXCLUDE_FROM_ALL)

# --- the engine as a library: everything but main(), so the tests link the same code ---------------------------
# Its headers use only the standard library. JUCE and Tracktion Engine stay inside.
add_library(gk_engine STATIC
    src/effect_plugin.cpp
    src/effect_plugin.h
    src/exact_timers.cpp
    src/exact_timers.h
    src/host.cpp
    src/host.h
    src/outline.cpp
    src/outline.h
    src/stretch.cpp
    src/stretch.h
    src/window_picture.cpp
    src/window_picture.h)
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
    # Tracktion's own time stretch stays off: the engine stretches with Rubber Band itself (src/stretch.cpp), ahead
    # of playing, so that playback and a render get the same samples. Elastique is proprietary and stays off.
    TRACKTION_ENABLE_TIMESTRETCH_SOUNDTOUCH=0
    TRACKTION_ENABLE_TIMESTRETCH_RUBBERBAND=0
    TRACKTION_ENABLE_TIMESTRETCH_ELASTIQUE=0)
target_link_libraries(gk_engine PUBLIC gk_protocol nlohmann_json::nlohmann_json)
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

# --- the link to the app: JSON-RPC over a WebSocket on 127.0.0.1 ------------------------------------------------
include(FetchContent)

# Boost 1.93.0 for Boost.Beast and Asio. Headers only: nothing of Boost is built. The checksum is the one Boost
# publishes beside the archive.
FetchContent_Declare(boost_headers
    URL https://github.com/boostorg/boost/releases/download/boost-1.93.0/boost-1.93.0-b2-nodocs.tar.xz
    URL_HASH SHA256=1baff5ff15cf3a36b09711761b2487bab4ad8a32b752419e60ea0c99ee04320f
    DOWNLOAD_EXTRACT_TIMESTAMP FALSE
    SOURCE_SUBDIR no-such-folder)   # only unpack it: don't run Boost's own build
FetchContent_Declare(nlohmann_json
    URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
    URL_HASH SHA256=42f6e95cad6ec532fd372391373363b62a14af6d771056dbfc86160e6dfff7aa
    DOWNLOAD_EXTRACT_TIMESTAMP FALSE)
FetchContent_MakeAvailable(boost_headers nlohmann_json)

# JSON Schema validation, on the JSON library above. 2.4.1, pinned by its commit.
FetchContent_Declare(json_schema_validator
    GIT_REPOSITORY https://github.com/pboettch/json-schema-validator.git
    GIT_TAG 9abddfa905bb4889cc4ae55f87adcaa71dd3bc23
    GIT_SHALLOW FALSE)
set(JSON_VALIDATOR_INSTALL OFF CACHE BOOL "" FORCE)
set(JSON_VALIDATOR_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(JSON_VALIDATOR_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(JSON_VALIDATOR_SHARED_LIBS OFF CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(json_schema_validator)

# Rubber Band Library 4.0.0 for time stretch, pinned by the commit of its tag v4.0.0. GPL-2.0-or-later. Built from
# its single source file, which brings its own FFT and resampler: nothing else is linked, and its own build is not run.
FetchContent_Declare(rubberband
    GIT_REPOSITORY https://github.com/breakfastquay/rubberband.git
    GIT_TAG 1d95888bec3ae0a17c0c4af791810d5a63f6bc35
    GIT_SHALLOW FALSE
    SOURCE_SUBDIR no-such-folder)
FetchContent_MakeAvailable(rubberband)
add_library(gk_rubberband STATIC "${rubberband_SOURCE_DIR}/single/RubberBandSingle.cpp")
target_include_directories(gk_rubberband SYSTEM PUBLIC "${rubberband_SOURCE_DIR}")
set_target_properties(gk_rubberband PROPERTIES FOLDER "third party")
# The same code on all three systems: its own FFT on macOS too, where it would otherwise take Apple's
target_compile_definitions(gk_rubberband PRIVATE ALREADY_CONFIGURED USE_BQRESAMPLER=1 USE_BUILTIN_FFT=1 NO_TIMING=1 NO_THREADING=1 NO_THREAD_CHECKS=1)
target_link_libraries(gk_engine PRIVATE gk_rubberband)
if(MSVC)
    target_compile_options(gk_rubberband PRIVATE /w)
    target_compile_definitions(gk_rubberband PRIVATE NOMINMAX _USE_MATH_DEFINES)
else()
    target_compile_options(gk_rubberband PRIVATE -w)
endif()
if(APPLE)
    # With Apple's FFT the library takes sine and cosine from Apple too. Without it, it reaches for sincosf(),
    # which is GNU's and not there on macOS. This tells it to call sin() and cos().
    target_compile_definitions(gk_rubberband PRIVATE LACK_SINCOS)
endif()

# The protocol: the schema source of packages/protocol, built into the engine as it is. No JUCE in this library.
set(GK_PROTOCOL_JSON "${CMAKE_CURRENT_SOURCE_DIR}/../packages/protocol/schema/protocol.json")
set(GK_PROTOCOL_CPP "${CMAKE_CURRENT_BINARY_DIR}/generated/protocol_json.cpp")
add_custom_command(
    OUTPUT "${GK_PROTOCOL_CPP}"
    COMMAND ${CMAKE_COMMAND} -DINPUT=${GK_PROTOCOL_JSON} -DOUTPUT=${GK_PROTOCOL_CPP} -DNAME=gk_protocol_json
            -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed.cmake"
    DEPENDS "${GK_PROTOCOL_JSON}" "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed.cmake"
    COMMENT "Building the protocol into the engine"
    VERBATIM)
add_library(gk_protocol STATIC src/schemas.cpp src/schemas.h src/statediff.cpp src/statediff.h src/project.cpp src/project.h src/project_commands.cpp src/project_commands.h src/made_sound.cpp src/made_sound.h
    src/effects/effect.h src/effects/effects.cpp src/effects/eq.h src/effects/eq.cpp src/effects/compressor.h src/effects/compressor.cpp src/effects/dynamics.h src/effects/gate.h src/effects/gate.cpp src/effects/de_esser.h src/effects/de_esser.cpp src/effects/bus_compressor.h src/effects/bus_compressor.cpp src/effects/stereo_width.h src/effects/stereo_width.cpp src/effects/oversampling.h src/effects/oversampling.cpp src/effects/saturation.h src/effects/saturation.cpp src/effects/limiter.h src/effects/limiter.cpp src/effects/delay.h src/effects/delay.cpp src/effects/glitch.h src/effects/glitch.cpp src/effects/sweep.h src/effects/sweep.cpp src/effects/reverb.h src/effects/reverb.cpp src/automation.h src/automation.cpp src/plugin_library.h src/plugin_library.cpp src/plugin_values.h src/plugin_values.cpp src/loudness.h src/loudness.cpp src/levels.h src/levels.cpp src/analysis.h src/analysis.cpp src/measure.h src/measure.cpp "${GK_PROTOCOL_CPP}")
target_compile_features(gk_protocol PUBLIC cxx_std_20)
target_include_directories(gk_protocol PUBLIC src)
target_link_libraries(gk_protocol PUBLIC nlohmann_json::nlohmann_json PRIVATE nlohmann_json_schema_validator)
if(MSVC)
    target_compile_options(gk_protocol PRIVATE /W4)
else()
    target_compile_options(gk_protocol PRIVATE -Wall -Wextra)
endif()

add_library(gk_link STATIC
    src/link_server.cpp
    src/link_server.h
    src/rpc.cpp
    src/rpc.h)
target_include_directories(gk_link PUBLIC src)
target_include_directories(gk_link SYSTEM PRIVATE "${boost_headers_SOURCE_DIR}")
target_compile_definitions(gk_link PRIVATE BOOST_ALL_NO_LIB BOOST_ASIO_NO_DEPRECATED)
target_link_libraries(gk_link PUBLIC gk_engine gk_protocol PRIVATE nlohmann_json::nlohmann_json)
if(WIN32)
    target_compile_definitions(gk_link PRIVATE _WIN32_WINNT=0x0A00 WIN32_LEAN_AND_MEAN NOMINMAX)
    target_link_libraries(gk_link PRIVATE ws2_32 mswsock)
else()
    find_package(Threads REQUIRED)
    target_link_libraries(gk_link PRIVATE Threads::Threads)
endif()
if(MSVC)
    target_compile_options(gk_link PRIVATE /W4 /bigobj)
else()
    target_compile_options(gk_link PRIVATE -Wall -Wextra)
endif()

# --- the program -----------------------------------------------------------------------------------------------
add_executable(groovekeeper-engine src/main.cpp)
target_link_libraries(groovekeeper-engine PRIVATE gk_link)

# --- tests -----------------------------------------------------------------------------------------------------
if(GK_BUILD_TESTS)
    FetchContent_Declare(Catch2
        GIT_REPOSITORY https://github.com/catchorg/Catch2.git
        GIT_TAG v3.16.1
        GIT_SHALLOW TRUE)
    FetchContent_MakeAvailable(Catch2)

    add_executable(gk_engine_tests tests/render_test.cpp tests/rpc_test.cpp tests/plugin_test.cpp tests/project_sound_test.cpp tests/plugin_project_test.cpp tests/compare_test.cpp tests/outline_test.cpp)
    if(MSVC)
        target_compile_options(gk_engine_tests PRIVATE /utf-8)
    endif()
    target_link_libraries(gk_engine_tests PRIVATE gk_link nlohmann_json::nlohmann_json Catch2::Catch2WithMain)

    # Tests of what needs no JUCE: quick to build and to run
    add_executable(gk_project_tests tests/schema_test.cpp tests/statediff_test.cpp tests/project_test.cpp tests/commands_test.cpp tests/effects_test.cpp tests/glitch_test.cpp tests/oversampling_test.cpp tests/colour_test.cpp tests/space_test.cpp tests/automation_test.cpp tests/plugin_library_test.cpp tests/plugin_values_test.cpp tests/loudness_test.cpp tests/levels_test.cpp tests/ebu_files_test.cpp tests/analysis_test.cpp tests/measure_test.cpp)
    target_link_libraries(gk_project_tests PRIVATE gk_protocol Catch2::Catch2WithMain)
    if(MSVC)
        # The tests hold names with letters outside ASCII: the source files are UTF-8, and so are the strings in them
        target_compile_options(gk_project_tests PRIVATE /utf-8)
    endif()
    target_compile_definitions(gk_project_tests PRIVATE
        GK_PROTOCOL_EXAMPLES="${CMAKE_CURRENT_SOURCE_DIR}/../packages/protocol/schema/examples.json"
        GK_EQ_CURVES="${CMAKE_CURRENT_SOURCE_DIR}/tests/eq_curves.json")

    # The plugin tests need the test plugin, and the engine program as the scanner
    add_subdirectory(tests/test_plugin)
    # Where JUCE puts the plugin's bundle. Not LIBRARY_OUTPUT_DIRECTORY: on Linux that is a folder inside the bundle.
    get_target_property(GK_TEST_PLUGIN_FILE gk_test_gain_VST3 JUCE_PLUGIN_ARTEFACT_FILE)
    add_dependencies(gk_engine_tests gk_test_gain_VST3 groovekeeper-engine)
    target_compile_definitions(gk_engine_tests PRIVATE
        GK_TEST_PLUGIN_FILE="${GK_TEST_PLUGIN_FILE}"
        GK_ENGINE_PROGRAM="$<TARGET_FILE:groovekeeper-engine>")

    enable_testing()
    add_test(NAME engine COMMAND gk_engine_tests)
    add_test(NAME project COMMAND gk_project_tests)
endif()

# A small effect plugin, built from this repository, for the engine's plugin tests: CI needs no third-party
# download. It halves the signal, has one parameter and a window. It is not shipped.
#
# With the environment variable GK_TEST_PLUGIN it misbehaves on purpose, so the tests can show what the engine
# does with a bad plugin: "hang-on-load", "die-on-load", "die-on-process". "late" makes it 480 samples late, which
# it tells its host. A copy of it does the same by its name: "GK Hangs", "GK Dies", "GK Falls", "GK Late".
juce_add_plugin(gk_test_gain
    PRODUCT_NAME "GK Test Gain"
    COMPANY_NAME "Groovekeeper"
    BUNDLE_ID "app.groovekeeper.test-gain"
    PLUGIN_MANUFACTURER_CODE Gkpr
    PLUGIN_CODE Gktg
    FORMATS VST3
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT FALSE
    NEEDS_MIDI_OUTPUT FALSE
    COPY_PLUGIN_AFTER_BUILD FALSE
    VST3_CATEGORIES Fx Tools)

target_sources(gk_test_gain PRIVATE TestGain.cpp)
target_compile_features(gk_test_gain PRIVATE cxx_std_20)
target_compile_definitions(gk_test_gain PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0)
target_link_libraries(gk_test_gain
    PRIVATE juce::juce_audio_utils
    PUBLIC juce::juce_recommended_config_flags)

# The Windows app carries its C runtime inside (see .cargo/config.toml), so the
# C code built for it (SDL) has to be built the same way, or the two do not link.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded" CACHE STRING "" FORCE)

cmake_minimum_required(VERSION 3.20)
project(rda VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_AUTOMOC ON)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

find_package(Qt6 6.2 REQUIRED COMPONENTS Core Gui Network WebSockets)

add_executable(rda
    src/main.cpp
    include/rda/rfb/RfbServer.h
    include/rda/rfb/RfbSession.h
    src/capture/QtScreenSource.cpp
    src/capture/SyntheticScreenSource.cpp
    src/input/LoggingInputInjector.cpp
    src/input/X11InputInjector.cpp
    include/rda/rfb/DirtyTracker.h
    src/rfb/DirtyTracker.cpp
    src/rfb/RfbServer.cpp
    src/rfb/RfbSession.cpp
)

target_include_directories(rda PRIVATE include)
target_link_libraries(rda PRIVATE Qt6::Core Qt6::Gui Qt6::Network Qt6::WebSockets)
target_compile_options(rda PRIVATE -Wall -Wextra)

if(UNIX AND NOT APPLE)
    option(RDA_ENABLE_X11 "Enable X11/XTest input injection" ON)
    if(RDA_ENABLE_X11)
        find_package(X11)
        find_library(XTST_LIBRARY NAMES Xtst)
        if(X11_FOUND AND XTST_LIBRARY)
            target_compile_definitions(rda PRIVATE RDA_HAVE_X11)
            target_include_directories(rda PRIVATE ${X11_INCLUDE_DIR})
            target_link_libraries(rda PRIVATE ${X11_LIBRARIES} ${XTST_LIBRARY})
            message(STATUS "X11/XTest input injection: enabled")
        else()
            message(STATUS "X11/XTest not found; input injection falls back to logging")
        endif()
    endif()
endif()

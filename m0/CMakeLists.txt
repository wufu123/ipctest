cmake_minimum_required(VERSION 3.20)
project(rda_m0 VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

find_package(Qt6 6.2 REQUIRED COMPONENTS Core Gui Network)

add_executable(rda-m0
    src/main.cpp
    src/capture/SyntheticScreenSource.cpp
)

target_include_directories(rda-m0 PRIVATE include)
target_link_libraries(rda-m0 PRIVATE Qt6::Core Qt6::Gui Qt6::Network)
target_compile_options(rda-m0 PRIVATE -Wall -Wextra)

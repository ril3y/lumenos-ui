cmake_minimum_required(VERSION 3.21)
project(lumenos-ui VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)

find_package(Qt6 6.5 REQUIRED COMPONENTS Quick Gui)
qt_standard_project_setup(REQUIRES 6.5)

qt_add_executable(lumenos-ui src/main.cpp)

# Theme.qml is a QML singleton (holds the design-kit tokens + scene state).
set_source_files_properties(qml/Theme.qml PROPERTIES QT_QML_SINGLETON_TYPE TRUE)

qt_add_qml_module(lumenos-ui
    URI LumenOsUi
    VERSION 1.0
    QML_FILES
        qml/Main.qml
        qml/Theme.qml
        qml/Clock.qml
        qml/WeatherBadge.qml
        qml/TideLine.qml
        qml/SceneBackground.qml
    RESOURCES
        assets/logos/LumenOS-daybreak.svg
        assets/logos/LumenOS-sunwash.svg
        assets/logos/LumenOS-quiet-white.svg
)

target_link_libraries(lumenos-ui PRIVATE Qt6::Quick Qt6::Gui)

install(TARGETS lumenos-ui RUNTIME DESTINATION bin)

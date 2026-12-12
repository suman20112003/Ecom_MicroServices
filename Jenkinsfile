
pipeline {
    agent any

    tools {
        nodejs 'NodeJS-22'
    }

    stages {

        stage('Verify Environment') {
            steps {
                sh '''
                    echo "Node.js version:"
                    node --version

                    echo "NPM version:"
                    npm --version

                    echo "Docker version:"
                    docker --version
                '''
            }
        }

        stage('Install Dependencies') {
            steps {
                sh '''
                    for service in auth-service order-service payment-service frontend; do
                        echo "Installing $service dependencies"
                        cd "$WORKSPACE/$service"
                        npm ci
                    done
                '''
            }
        }

        stage('Integration Tests') {
            steps {
                sh 'node scripts/test.js'
            }
        }

        stage('Build Docker Images') {
            steps {
                sh '''
                    for service in auth-service order-service payment-service frontend; do
                        echo "Building Docker image for $service"

                        docker build \
                            -t "$service:$BUILD_NUMBER" \
                            "$WORKSPACE/$service"
                    done
                '''
            }
        }

        stage('Push Docker Images') {
            steps {
                withCredentials([
                    usernamePassword(
                        credentialsId: 'dockerhub-credentials',
                        usernameVariable: 'DOCKERHUB_USERNAME',
                        passwordVariable: 'DOCKERHUB_TOKEN'
                    )
                ]) {
                    sh '''
                        echo "$DOCKERHUB_TOKEN" | docker login \
                            -u "$DOCKERHUB_USERNAME" \
                            --password-stdin

                        for service in auth-service order-service payment-service frontend; do
                            echo "Pushing $service image"

                            docker tag \
                                "$service:$BUILD_NUMBER" \
                                "$DOCKERHUB_USERNAME/$service:$BUILD_NUMBER"

                            docker push \
                                "$DOCKERHUB_USERNAME/$service:$BUILD_NUMBER"
                        done

                        docker logout
                    '''
                }
            }
        }
    }

    post {
        success {
            echo 'CI/CD pipeline completed successfully!'
        }

        failure {
            echo 'Pipeline failed. Please check the console output.'
        }

        always {
            echo 'Jenkins pipeline execution finished.'
        }
    }
}
